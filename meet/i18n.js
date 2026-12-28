import { embedded, readAsset } from './resources.js'

const languages = {
  en: { name: 'English', direction: 'ltr' },
  es: { name: 'Español', direction: 'ltr' },
  'pt-BR': { name: 'Português (Brasil)', direction: 'ltr' },
  fr: { name: 'Français', direction: 'ltr' },
  de: { name: 'Deutsch', direction: 'ltr' },
  ar: { name: 'العربية', direction: 'rtl' },
  hi: { name: 'हिन्दी', direction: 'ltr' },
  'zh-Hans': { name: '简体中文', direction: 'ltr' },
  ja: { name: '日本語', direction: 'ltr' },
}
const preferenceKey = 'ps-web-tools-meeting-language'
const catalogCacheName = 'ps-web-tools-locales-meeting-1'
const ignored = 'script, style, template, [translate="no"], [data-i18n-skip], [aria-hidden="true"]'
const textExcluded = `${ignored}, code, pre, kbd`
const translatableAttributes = ['aria-label', 'aria-description', 'placeholder', 'title', 'alt']
const parameter = /\{([a-z][a-z0-9_]*)\}/gi
const plurals = new Map()
const numbers = new Map()
const catalogs = new Map([['en', new Map()]])

let activeLocale = 'en'
let preference = 'auto'
let snapshot = []
let initialization
let generation = 0

export function locale() { return activeLocale }
export function languageName() { return languages[activeLocale].name }

function localeCandidates(preferred) {
  const choices = new Set()
  for (const tag of preferred) {
    if (typeof tag !== 'string') continue
    let requested
    try { requested = new Intl.Locale(tag) } catch { continue }
    const parts = requested.baseName.split('-')
    while (parts.length) {
      const candidate = parts.join('-')
      if (Object.hasOwn(languages, candidate)) {
        choices.add(candidate)
        break
      }
      parts.pop()
    }
    if (requested.language === 'pt') choices.add('pt-BR')
    if (requested.language === 'zh' && requested.maximize().script === 'Hans') choices.add('zh-Hans')
  }
  return [...choices, ...(!choices.has('en') ? ['en'] : [])]
}

export function resolveLocale(preferred = []) {
  return localeCandidates(preferred)[0]
}

function formatter(cache, Constructor, language) {
  if (!cache.has(language)) cache.set(language, new Constructor(language))
  return cache.get(language)
}

function variant(message, language, count) {
  if (typeof message === 'string') return message
  const rule = Number.isFinite(count) ? formatter(plurals, Intl.PluralRules, language).select(count) : 'other'
  const selected = message?.[rule]
  return typeof selected === 'string' && selected.trim() ? selected : message?.other || ''
}

export function t(source, values = {}) {
  if (!source) return ''
  const key = typeof source === 'string' ? source : source.other
  const translated = variant(catalogs.get(activeLocale)?.get(key), activeLocale, values.count)
  const text = translated || variant(source, 'en', values.count)
  return text.replace(parameter, (match, name) => {
    if (!Object.hasOwn(values, name)) return match
    const value = values[name]
    return typeof value === 'number' && Number.isFinite(value)
      ? formatter(numbers, Intl.NumberFormat, activeLocale).format(value)
      : String(value ?? '')
  })
}

function readSnapshot() {
  const entries = []
  const reader = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const recordText = node => {
    const original = node.nodeValue
    const source = original.trim()
    if (!source || node.parentElement?.closest(textExcluded)) return
    const start = original.indexOf(source)
    const before = original.slice(0, start)
    const after = original.slice(start + source.length)
    entries.push({
      node, source, last: original,
      read: () => node.nodeValue,
      write: value => { node.nodeValue = before + value + after },
    })
  }
  for (let node = reader.nextNode(); node; node = reader.nextNode()) recordText(node)
  const title = document.querySelector('title')?.firstChild
  if (title) recordText(title)
  const selectors = translatableAttributes.map(name => `[${name}]`).join(',')
  for (const element of document.body.querySelectorAll(selectors)) {
    if (element.closest(ignored)) continue
    for (const name of translatableAttributes) {
      const source = element.getAttribute(name)
      if (!source?.trim()) continue
      entries.push({
        node: element, source, last: source,
        read() { return this.node.getAttribute(name) },
        write(value) { this.node.setAttribute(name, value) },
      })
    }
  }
  return entries
}

// A private editor can be replaced between calls to discard its undo
// history. Keep translating its original labels and placeholder.
export function replaceLocalizedField(previous, next) {
  for (const entry of snapshot) if (entry.node === previous) entry.node = next
}

export function staticSources() {
  return [...new Set(snapshot.map(entry => entry.source))].sort()
}

function translateSnapshot() {
  for (const entry of snapshot) {
    if (!entry.node.isConnected || entry.read() !== entry.last) continue
    entry.write(t(entry.source))
    entry.last = entry.read()
  }
}

async function readCatalog(response) {
  if (!response?.ok) return null
  try {
    const dictionary = await response.json()
    if (!dictionary || typeof dictionary !== 'object' || Array.isArray(dictionary)) return null
    const valid = Object.entries(dictionary).filter(([, value]) => typeof value === 'string'
      ? value.trim()
      : typeof value?.other === 'string' && value.other.trim())
    return valid.length ? new Map(valid) : null
  } catch {
    return null
  }
}

async function loadCatalog(tag, signal) {
  if (catalogs.has(tag)) return true
  if (embedded) {
    try {
      const messages = await readCatalog(await readAsset('locales/' + tag + '.json', { signal }))
      if (messages) catalogs.set(tag, messages)
      return Boolean(messages)
    } catch { return false }
  }
  const url = new URL(`./locales/${tag}.json`, import.meta.url)
  // Cache a usable pack on the first visit, even before the service worker controls this tab.
  const cache = await globalThis.caches?.open(catalogCacheName).catch(() => null)
  let messages
  if (!signal.aborted) {
    try {
      const response = await fetch(url, { signal, redirect: 'error', cache: 'no-cache' })
      messages = await readCatalog(response.clone())
      if (messages && !response.redirected) await cache?.put(url, response).catch(() => {})
    } catch { /* The last usable copy can still be read offline. */ }
  }
  if (!messages && cache) {
    try { messages = await readCatalog(await cache.match(url)) } catch { /* English strings remain available. */ }
  }
  if (messages) catalogs.set(tag, messages)
  return Boolean(messages)
}

function browserLanguages() {
  const { languages: ordered, language } = navigator
  return ordered?.length ? ordered : language ? [language] : []
}

async function applyLanguage() {
  const revision = ++generation
  const requested = preference
  const candidates = requested === 'auto' ? localeCandidates(browserLanguages()) : [requested, 'en']
  const timeout = AbortSignal.timeout(4_000)
  for (const tag of candidates) {
    const available = await loadCatalog(tag, timeout)
    if (revision !== generation) return activeLocale
    if (!available) continue
    activeLocale = tag
    break
  }
  document.documentElement.lang = activeLocale
  document.documentElement.dir = languages[activeLocale].direction
  translateSnapshot()
  const picker = document.getElementById('settings-language')
  if (picker) picker.value = requested
  const message = requested !== 'auto' && requested !== activeLocale
    ? t('Language unavailable. Showing English.')
    : ''
  const status = document.getElementById('settings-language-status')
  if (status) status.textContent = message
  window.dispatchEvent(new CustomEvent('meeting-languagechange', { detail: { locale: activeLocale, preference: requested } }))
  return activeLocale
}

function readPreference() {
  try {
    const stored = localStorage.getItem(preferenceKey)
    if (Object.hasOwn(languages, stored)) return stored
  } catch { /* Language selection still works for this page. */ }
  return 'auto'
}

export function setLanguage(tag) {
  if (tag !== 'auto' && !Object.hasOwn(languages, tag)) return Promise.resolve(activeLocale)
  preference = tag
  try {
    if (tag === 'auto') localStorage.removeItem(preferenceKey)
    else localStorage.setItem(preferenceKey, tag)
  } catch { /* Language selection still works for this page. */ }
  return applyLanguage()
}

export function initializeLocalization() {
  if (initialization) return initialization
  snapshot = readSnapshot()
  preference = readPreference()
  const picker = document.getElementById('settings-language')
  if (picker) {
    for (const [tag, { name, direction }] of Object.entries(languages)) {
      const option = new Option(name, tag)
      option.lang = tag
      option.dir = direction
      option.translate = false
      picker.append(option)
    }
    picker.value = preference
    picker.addEventListener('change', () => void setLanguage(picker.value))
  }
  window.addEventListener('languagechange', () => { if (preference === 'auto') void applyLanguage() })
  initialization = applyLanguage()
  return initialization
}
