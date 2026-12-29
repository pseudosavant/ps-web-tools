import { locale, t } from './i18n.js'
import { stamp } from './transcript.js'

// Provider output is untrusted. Recognize a few whole-line conventions and
// leave everything else as text. Keep headings in the meeting's language.
function lines(summary) {
  return summary.replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .split('\n').map(raw => {
      const line = raw.trim()
      const title = /^#{1,3}\s+(.{1,100})$/.exec(line) || /^\*\*([^*]{1,100})\*\*[:：]?$/.exec(line)
      if (title) return { type: 'heading', text: title[1].trim() }
      // Older plain-text summaries often used one line ending in a colon.
      if (/^[\p{L}\p{M} -]{1,70}[:：]$/u.test(line)) return { type: 'heading', text: line }
      if (/^[-*•]\s+/.test(line)) return { type: 'item', text: line.slice(1).trim() }
      return { type: 'text', text: line }
    })
}

// Only app-generated headings and bullets should format the Markdown export.
// Escape links, embedded images, raw HTML and common automatic link forms.
function escapeMarkdown(text) {
  return text.replace(/[\\\x60*_~<>&[\]@$|#!]/g, '\\$&')
    .replace(/^[-+=]/, '\\$&').replace(/^(\d{1,9})([.)])/, '$1\\$2')
    .replace(/:(?=\/\/)/g, '\\:').replace(/\b(www)\./gi, '$1\\.')
}

export function summaryText(summary, markdown = false) {
  const output = []
  if (markdown) output.push('# ' + escapeMarkdown(t('Summary')), '')
  for (const { type, text } of lines(summary)) {
    const value = markdown ? escapeMarkdown(text) : text
    if (type === 'item') output.push('- ' + value)
    else if (type === 'heading' && markdown) {
      if (output.at(-1)) output.push('')
      output.push('## ' + value, '')
    } else output.push(value)
  }
  return output.join('\n').trim()
}

// Match the timestamp the provider actually saw. If two microphones start
// within the same second, play from the earlier cue so neither is skipped.
export function cueTimes(cues, durationMs) {
  const times = new Map()
  for (const { start } of cues) {
    if (!Number.isFinite(start) || start < 0 || start >= durationMs) continue
    const key = stamp(start)
    if (!times.has(key) || times.get(key) > start) times.set(key, start)
  }
  return times
}

// Cues are ordered by start, but overlapping voices can finish in any order.
// Keep the latest end seen so far to find all active lines after a seek.
export function indexCues(cues, language) {
  const names = new Set()
  let latest = 0, terms
  const through = cues.map(cue => {
    names.add(cue.speaker)
    latest = Math.max(latest, cue.end)
    return latest
  })
  const normalize = value => value.normalize('NFC').toLocaleLowerCase(language)
  function filter(speaker, search) {
    const query = normalize(search.trim())
    if (!speaker && !query) return cues
    if (query) terms ??= cues.map(cue => {
      const times = cue.parts ? cue.parts.map(part => stamp(part.start)).join(' ') : stamp(cue.start)
      return normalize(times + ' ' + cue.speaker + ' ' + cue.text)
    })
    return cues.filter((cue, i) => (!speaker || cue.speaker === speaker) && (!query || terms[i].includes(query)))
  }
  function at(ms, speaker) {
    const active = []
    let lo = 0, hi = cues.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (cues[mid].start <= ms) lo = mid + 1
      else hi = mid
    }
    for (let i = lo - 1; i >= 0 && through[i] > ms; i--) {
      const cue = cues[i]
      if (cue.end > ms && (!speaker || cue.speaker === speaker)) active.push(cue)
    }
    return active
  }
  return { names, filter, at }
}

export function setupRecap(audio, preview) {
  const output = document.getElementById('summary-output')
  const box = document.getElementById('summary-text')
  const jump = document.getElementById('summary-jump')
  const pause = document.getElementById('summary-pause')
  const controls = document.getElementById('summary-tools')
  const citations = new Map()
  let rendered, renderedSummary, language
  jump.onchange = () => {
    const heading = box.querySelectorAll('h4')[jump.selectedIndex - 1]
    jump.selectedIndex = 0
    if (!heading) return
    heading.focus({ preventScroll: true })
    box.scrollTop += heading.getBoundingClientRect().top - box.getBoundingClientRect().top - 12
    box.scrollIntoView({ block: 'nearest' })
  }
  box.onclick = event => {
    const button = event.target.closest('[data-cue]')
    if (button) void preview.playAt(Number(button.dataset.cue))
  }
  pause.onclick = () => {
    const here = box.querySelector('[aria-current=time]')
    preview.pause()
    if (here) here.focus({ preventScroll: true })
  }
  function sync() {
    pause.disabled = audio.paused
    pause.hidden = !citations.size || audio.paused
    // Short recaps already show every section. Recheck on resize, including
    // orientation changes and opening the transcript below the summary.
    jump.hidden = jump.length < 3 || box.scrollHeight <= box.clientHeight + 1
    controls.hidden = jump.hidden && pause.hidden
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(sync).observe(box)
  audio.addEventListener('play', sync)
  audio.addEventListener('pause', sync)

  function render(take) {
    const notes = take?.notes
    if (notes?.summary && rendered === notes && renderedSummary === notes.summary && language === locale()) return
    rendered = notes?.summary ? notes : null
    renderedSummary = notes?.summary
    box.scrollTop = 0
    language = locale()
    output.hidden = !rendered
    box.replaceChildren()
    jump.replaceChildren()
    citations.clear()
    controls.hidden = true
    if (!rendered) return
    // Keep oversized or unusually dense output readable without expanding
    // it into an unbounded number of interactive elements.
    const rows = notes.summary.length <= 65536 && lines(notes.summary)
    if (!rows || rows.length > 1000) {
      box.textContent = notes.summary
      return
    }
    const times = cueTimes(notes.cues, take.files.durationMs)
    const content = document.createDocumentFragment()
    jump.append(new Option(t('Jump to section'), ''))
    let list, buttons = 0
    for (const { type, text } of rows) {
      if (!text) continue
      const row = document.createElement(type === 'heading' ? 'h4' : type === 'item' ? 'li' : 'p')
      row.dir = 'auto'
      if (type === 'item') {
        if (!list) content.append(list = document.createElement('ul'))
        list.append(row)
      } else {
        list = null
        content.append(row)
      }
      if (type === 'heading') {
        row.tabIndex = -1
        row.textContent = text
        const option = new Option(text)
        option.dir = 'auto'
        jump.append(option)
        continue
      }
      let from = 0
      for (const match of text.matchAll(/\[(\d{2,}:\d\d:\d\d)\]/g)) {
        const time = match[1]
        if (buttons >= 256 || !times.has(time)) continue
        const button = document.createElement('button')
        button.type = 'button'
        const start = times.get(time)
        button.dataset.cue = start
        if (!citations.has(start)) citations.set(start, [])
        citations.get(start).push(button)
        button.setAttribute('aria-label', t('Play from {time}', { time }))
        button.dir = 'ltr'
        button.textContent = time
        row.append(text.slice(from, match.index), button)
        from = match.index + match[0].length
        buttons++
      }
      row.append(text.slice(from))
    }
    box.append(content)
    sync()
  }
  return { render, citations }
}
