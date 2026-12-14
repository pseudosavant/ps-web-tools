import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { initializeLocalization, locale, resolveLocale, setLanguage, staticSources, t } from '../i18n.js'

test('shipped catalogs cover the same interface messages and preserve named parameters', async () => {
  const languages = ['ar', 'de', 'es', 'fr', 'hi', 'ja', 'pt-BR', 'zh-Hans']
  const catalogs = await Promise.all(languages.map(async tag => {
    const path = new URL(`../locales/${tag}.json`, import.meta.url)
    return [tag, JSON.parse(await readFile(path, 'utf8'))]
  }))
  const keys = Object.keys(catalogs[0][1]).sort()
  const parameters = text => [...new Set(text.match(/\{[a-z][a-z0-9_]*\}/gi) ?? [])].sort()
  for (const [tag, messages] of catalogs) {
    assert.deepEqual(Object.keys(messages).sort(), keys, tag)
    for (const [source, message] of Object.entries(messages)) {
      const variants = typeof message === 'string' ? { other: message } : message
      assert.ok(variants?.other, `${tag}: ${source}`)
      for (const [category, value] of Object.entries(variants)) {
        assert.ok(typeof value === 'string' && value.trim(), `${tag}: ${source}`)
        const required = parameters(source)
        const found = parameters(value)
        const optionalCount = category !== 'other' && !found.includes('{count}')
        assert.deepEqual(found, optionalCount ? required.filter(name => name !== '{count}') : required, `${tag}: ${source}`)
      }
    }
  }
})

test('language matching follows browser order and respects Chinese script', () => {
  assert.equal(resolveLocale(['bad_tag', 'de-CH', 'en-US']), 'de')
  assert.equal(resolveLocale(['pt-PT', 'es-419']), 'pt-BR')
  assert.equal(resolveLocale(['zh-CN', 'fr']), 'zh-Hans')
  assert.equal(resolveLocale(['zh-Hant', 'fr-CA']), 'fr')
  assert.equal(resolveLocale(['zh-TW']), 'en')
  assert.equal(resolveLocale(['en-US', 'es']), 'en')
})

test('English source text supports named parameters and singular labels', () => {
  const offers = { one: '{count} file offer', other: '{count} file offers' }
  assert.equal(t(offers, { count: 1 }), '1 file offer')
  assert.equal(t(offers, { count: 1200 }), '1,200 file offers')
  assert.equal(t('{name} sent {file}', { name: 'Léa' }), 'Léa sent {file}')
})

test('language changes preserve edited content and reuse a cached pack offline', async () => {
  const bodyText = (nodeValue, excluded = false) => ({
    nodeValue,
    isConnected: true,
    parentElement: { closest: selectors => excluded && selectors.includes('code') },
  })
  const original = bodyText('  Hello  ')
  const changed = bodyText('Guest')
  const example = bodyText('Hello', true)
  const attributes = new Map([['aria-label', 'Close']])
  const button = {
    isConnected: true,
    closest: () => false,
    getAttribute: name => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value),
  }
  const window = new EventTarget()
  const browser = { languages: ['es-MX', 'fr-CA'] }
  const preference = new Map()
  const cached = new Map([
    ['hi.json', Response.json({ Hello: 'नमस्ते' })],
  ])
  function restoreGlobal(name, value) {
    const existing = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
    return () => {
      if (existing) Object.defineProperty(globalThis, name, existing)
      else delete globalThis[name]
    }
  }
  const document = {
    body: { querySelectorAll: () => [button] },
    documentElement: {},
    createTreeWalker() {
      const nodes = [original, changed, example]
      return { nextNode: () => nodes.shift() }
    },
    querySelector: () => null,
    getElementById: () => null,
  }
  const packs = new Map([
    ['fr.json', { Hello: 'Bonjour', Guest: 'Invité', Close: 'Fermer' }],
    ['ar.json', {
      Hello: 'مرحبًا',
      '{count} files': { one: { malformed: 'one' }, two: 'ملفان', other: '{count} ملفات' },
    }],
  ])
  const fetches = []
  const packName = url => url.pathname.split('/').at(-1)
  const restore = Object.entries({
    document, window,
    navigator: browser,
    NodeFilter: { SHOW_TEXT: 4 },
    localStorage: {
      getItem: key => preference.get(key),
      setItem: (key, value) => preference.set(key, value),
      removeItem: key => preference.delete(key),
    },
    caches: { open: async () => ({
      match: async url => cached.get(packName(url))?.clone(),
      put: async (url, response) => { cached.set(packName(url), response) },
    }) },
    fetch: async url => {
      const name = packName(url)
      fetches.push(name)
      if (name === 'hi.json') throw new TypeError('Offline')
      if (name === 'ja.json') return Response.json({ Hello: ['Invalid translation'] })
      return packs.has(name) ? Response.json(packs.get(name)) : new Response(null, { status: 404 })
    },
  }).map(([name, value]) => restoreGlobal(name, value))
  const events = []
  window.addEventListener('meeting-languagechange', event => events.push(event.detail))

  try {
    assert.equal(await initializeLocalization(), 'fr')
    assert.equal(original.nodeValue, '  Bonjour  ')
    assert.equal(changed.nodeValue, 'Invité')
    assert.equal(example.nodeValue, 'Hello')
    assert.equal(attributes.get('aria-label'), 'Fermer')
    assert.deepEqual(staticSources(), ['Close', 'Guest', 'Hello'])
    assert.ok(cached.has('fr.json'))
    assert.deepEqual(fetches, ['es.json', 'fr.json'])

    changed.nodeValue = 'Paul'
    assert.equal(await setLanguage('ar'), 'ar')
    assert.equal(document.documentElement.dir, 'rtl')
    assert.equal(document.documentElement.lang, 'ar')
    assert.equal(original.nodeValue, '  مرحبًا  ')
    assert.equal(changed.nodeValue, 'Paul')
    assert.equal(attributes.get('aria-label'), 'Close')
    assert.equal(t('{count} files', { count: 2 }), 'ملفان')
    assert.equal(t('{count} files', { count: 1 }), `${new Intl.NumberFormat('ar').format(1)} ملفات`)
    assert.deepEqual([...preference.values()], ['ar'])

    assert.equal(await setLanguage('hi'), 'hi')
    assert.equal(locale(), 'hi')
    assert.equal(original.nodeValue, '  नमस्ते  ')
    assert.equal(document.documentElement.dir, 'ltr')
    assert.equal(await setLanguage('ja'), 'en')
    assert.ok(!cached.has('ja.json'))
    assert.equal(original.nodeValue, '  Hello  ')

    browser.languages = ['fr']
    assert.equal(await setLanguage('auto'), 'fr')
    assert.equal(preference.size, 0)
    browser.languages = ['ar']
    const changedLanguage = new Promise(resolve => window.addEventListener('meeting-languagechange', resolve, { once: true }))
    window.dispatchEvent(new Event('languagechange'))
    await changedLanguage
    assert.equal(locale(), 'ar')
    assert.deepEqual(events.at(-1), { locale: 'ar', preference: 'auto' })
  } finally {
    restore.forEach(reset => reset())
  }
})
