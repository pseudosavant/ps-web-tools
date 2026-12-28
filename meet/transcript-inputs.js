import { t } from './i18n.js'
import { estimateSpeech, transcriptSpeakers } from './transcript.js'

// A retry cursor refers to positions in the original upload plan, including
// successful responses that arrived out of order. Keep that plan immutable.
export function fixedInputs(notes) {
  return Boolean(notes.complete || notes.track || notes.clips || notes.receipts?.size || notes.cues.length)
}

function chosen({ files, notes }) {
  return files.microphones.map((_, i) => i).filter(i => !notes.excluded?.has(i))
}

export function transcriptionFiles(take, indices = chosen(take)) {
  const { microphones, durationMs } = take.files
  if (!indices.length) throw Error('No microphones selected')
  // Assign unique names before removing any track. Review, speaker filters
  // and isolated playback all use the numbering of the complete recording.
  const names = transcriptSpeakers(take)
  return { durationMs, microphones: indices.map(i => ({ ...microphones[i], label: names[i] })) }
}

function total(take) {
  const sum = { count: 0, seconds: 0, ms: 0 }
  const indices = chosen(take)
  if (!indices.length) return
  for (const i of indices) {
    const row = take.notes.scans?.[i]
    if (!row) return
    sum.count += row.count
    sum.seconds += row.seconds
    sum.ms += row.ms
  }
  return sum
}

export function setMicrophone(take, index, include) {
  const { notes, files } = take
  if (notes.busy || fixedInputs(notes)) return
  if (index === 'all') notes.excluded = new Set(include ? [] : files.microphones.keys())
  else {
    if (!files.microphones[index]) return
    const excluded = notes.excluded ??= new Set()
    if (include) excluded.delete(index)
    else excluded.add(index)
  }
  notes.estimate = total(take)
  notes.message = notes.error = ''
}

export async function estimateInputs(take, signal, report, ranges) {
  const { notes } = take
  if (fixedInputs(notes)) return estimateSpeech(transcriptionFiles(take), notes, signal, report, ranges)
  const scans = notes.scans ??= []
  const indices = chosen(take)
  if (!indices.length) throw Error('No microphones selected')
  const missing = indices.filter(i => !scans[i])
  if (missing.length) {
    // Keep only totals for completed microphone scans. Changing a checkbox
    // or resuming an interrupted scan never needs to decode those again.
    await estimateSpeech(transcriptionFiles(take, missing), notes, signal, report, ranges,
      (i, estimate) => { scans[missing[i]] = estimate })
  }
  signal.throwIfAborted()
  return total(take)
}

export function setupInputs(panel, refresh) {
  const summary = panel.querySelector('summary')
  const all = panel.querySelector('input')
  const warning = document.getElementById('microphone-warning')
  all.onchange = () => {
    if (current) setMicrophone(current, 'all', all.checked)
    refresh()
  }
  const list = panel.querySelector('div')
  const hint = panel.querySelector('p')
  let current
  function clear() {
    current = null
    list.replaceChildren()
    panel.open = false
  }
  function render(take) {
    const { notes, files } = take
    const count = files.microphones.length
    const selected = count - (notes.excluded?.size || 0)
    warning.hidden = !selected || selected === count
    panel.hidden = count < 2
    if (panel.hidden) return selected
    if (current !== take) {
      clear()
      current = take
      transcriptSpeakers(take).forEach((name, i) => {
        const label = document.createElement('label')
        label.className = 'check'
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.onchange = () => {
          setMicrophone(take, i, input.checked)
          refresh()
        }
        const speaker = document.createElement('bdi')
        speaker.textContent = name
        const text = document.createElement('span')
        text.append(speaker)
        label.append(input, text, document.createElement('small'))
        list.append(label)
      })
    }
    const fixed = fixedInputs(notes)
    all.parentElement.hidden = count < 4 || fixed
    all.checked = selected === count
    all.indeterminate = selected > 0 && selected !== count
    all.disabled = notes.busy || fixed
    const numbers = new Intl.NumberFormat(document.documentElement.lang)
    summary.textContent = t('Microphones ({selected} of {total})', {
      selected: numbers.format(selected), total: numbers.format(count),
    })
    hint.textContent = t(fixed ? 'Resuming keeps the same microphones.' :
      selected ? '' : 'Select at least one microphone.')
    hint.hidden = !hint.textContent
    for (let i = 0; i < count; i++) {
      const [input, , detail] = list.children[i].children
      input.checked = !notes.excluded?.has(i)
      input.disabled = fixed || notes.busy
      const scan = notes.scans?.[i]
      detail.textContent = !fixed && scan ? scan.count
        ? t('Speech · {seconds} s', { seconds: numbers.format(Math.ceil(scan.ms / 100) / 10) })
        : t('No speech detected.') : ''
    }
    return selected
  }
  return { render, clear }
}
