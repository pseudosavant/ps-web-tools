import { createPreview } from './recording-player.js'
import { t } from './i18n.js'
import { configured, temporaryKey, selectedService, serviceName, saveService, removeKey, ServiceError, summarize } from './ai-services.js'
import { estimateSpeech, estimatedPrice, captions, stamp, newTranscript, transcribe } from './transcript.js'

const id = name => document.getElementById(name)

export function setupTranscripts({ showDialogue, download, protect, notify, onProgress }) {
  const services = id('services-dialog')
  const picker = id('ai-provider')
  const input = id('ai-key')
  const temporary = id('ai-temporary')
  const dialog = id('transcript-dialog')
  const search = id('transcript-search')
  const cuesList = id('transcript-cues')
  const feedback = id('transcript-feedback')
  const preview = createPreview(id('transcript-audio'), flash)
  let clearFeedback
  function flash(text) {
    clearTimeout(clearFeedback)
    feedback.textContent = text
    if (text) clearFeedback = setTimeout(() => { feedback.textContent = '' }, 5000)
  }
  let selected, job, renderedCount = 0

  function keyLabel() {
    const tabOnly = temporary.checked
    id('ai-storage').hidden = tabOnly
    id('ai-temporary-hint').hidden = !tabOnly
    input.setAttribute('aria-describedby', tabOnly ? 'ai-key-status ai-temporary-hint' : 'ai-key-status ai-storage')
    id('ai-save').textContent = t(tabOnly ? 'Use key' :
      input.value.trim() || !configured(picker.value) ? 'Save key' : 'Use this provider')
  }
  function resetKey() {
    input.value = ''
    id('ai-key-error').textContent = ''
    const saved = configured(picker.value)
    id('ai-forget').hidden = !saved
    temporary.checked = temporaryKey(picker.value)
    id('ai-temporary-option').hidden = saved
    id('ai-key-status').textContent = t(temporary.checked ? 'Key in this tab only. Leave blank to keep it.' :
      saved ? 'Key saved. Leave blank to keep it.' : 'No key saved')
    keyLabel()
  }
  function configure() {
    preview.pause()
    picker.value = selectedService()
    resetKey()
    showDialogue('services-dialog')
  }
  function save() {
    try {
      saveService(picker.value, input.value, temporary.checked)
      services.close()
    } catch (error) {
      id('ai-key-error').textContent = t(error.message)
      input.focus()
    }
  }
  id('settings-ai').onclick = id('transcript-settings').onclick = configure
  picker.onchange = resetKey
  temporary.onchange = keyLabel
  input.oninput = keyLabel
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); save() }
  }
  id('ai-save').onclick = save
  id('ai-forget').onclick = () => {
    try {
      removeKey(picker.value)
      if (job?.provider === picker.value) job.controller.abort()
      resetKey()
      if (!configured(picker.value)) id('ai-key-status').textContent = t('Key removed.')
      input.focus()
    } catch (error) { id('ai-key-error').textContent = t(error.message) }
  }
  services.addEventListener('close', () => {
    input.value = ''
    render()
  })

  function filterCues() {
    const query = search.value.trim().toLocaleLowerCase(document.documentElement.lang)
    let count = 0
    for (const row of cuesList.children) {
      row.hidden = query !== '' && !row.textContent.toLocaleLowerCase(document.documentElement.lang).includes(query)
      if (!row.hidden) count++
    }
    cuesList.scrollTop = 0
    cuesList.hidden = !count
    id('transcript-no-match').hidden = count > 0
  }
  search.oninput = filterCues
  cuesList.onclick = event => {
    const button = event.target.closest('[data-cue]')
    if (button) void preview.playAt(Number(button.dataset.cue))
  }

  function showCues(cues) {
    preview.select(selected.files.mix)
    if (renderedCount === cues.length) return
    renderedCount = cues.length
    const content = document.createDocumentFragment()
    for (const cue of cues) {
      const row = document.createElement('p')
      const time = document.createElement('button')
      time.type = 'button'
      time.dataset.cue = cue.start
      time.setAttribute('aria-label', t('Play from {time}', { time: stamp(cue.start) }))
      time.dir = 'ltr'
      time.textContent = stamp(cue.start)
      const speaker = document.createElement('bdi')
      speaker.textContent = cue.speaker
      const text = document.createElement('span')
      text.dir = 'auto'
      text.textContent = cue.text
      row.append(time, ' ', speaker, ' ', text)
      content.append(row)
    }
    cuesList.replaceChildren(content)
    filterCues()
  }

  function showProgress(progress) {
    const meter = id('transcript-progress')
    const percent = id('transcript-percent')
    percent.hidden = !progress
    if (progress) {
      meter.value = progress.fraction
      const value = Math.min(99, Math.floor(progress.fraction * 100))
      percent.textContent = (value / 100).toLocaleString(document.documentElement.lang, { style: 'percent' })
    } else meter.removeAttribute('value')
  }

  function showEstimate(estimate, provider) {
    id('transcript-estimate').hidden = Boolean(estimate)
    id('estimate').disabled = Boolean(job)
    id('estimate-result').hidden = !estimate
    if (!estimate) return
    const { ms, count } = estimate
    const price = estimatedPrice(provider, estimate)
    const time = stamp(Math.ceil(ms / 1000) * 1000)
    id('estimate-duration').textContent = count ? t({
      one: 'Remaining audio · {time} in one clip',
      other: 'Remaining audio · {time} across {count} clips',
    }, { time, count }) : t('No speech detected.')
    id('estimate-cost').hidden = !count || price === null
    id('estimate-cost').textContent = price === null ? '' : t('Estimated transcription cost · {cost} USD', {
      cost: price.toLocaleString(document.documentElement.lang, { minimumFractionDigits: 2, maximumFractionDigits: price < .01 ? 4 : 2 }),
    })
    id('estimate-details').hidden = !count
    id('estimate-details').textContent = t(price === null ? 'Check your provider’s rates for transcription and summaries.' :
      'Pricing can change. Summaries and retries cost extra.')
  }

  function progressText(notes) {
    return t(notes.estimating ? 'Checking microphone {current} of {total} on this device' :
      'Transcribing microphone {current} of {total}', notes.progress)
  }

  function render() {
    if (!selected || !dialog.open) return
    const { date, notes } = selected
    const { busy, complete, cues, summary, error, message, progress } = notes
    const provider = busy ? job.provider : selectedService()
    const name = serviceName(provider)
    const ready = configured(provider)
    const unavailable = !complete && typeof globalThis.OfflineAudioContext !== 'function'
    id('transcript-take').textContent = date.toLocaleString(document.documentElement.lang)
    id('transcript-provider').textContent = name
    id('transcript-settings').textContent = t(ready ? 'Change provider or key' : 'Add API key')
    id('transcript-settings').disabled = busy
    id('transcript-start').hidden = busy || complete || unavailable
    id('transcript-settings').hidden = unavailable
    id('transcript-disclosure').textContent = t('Send speech clips from each microphone to {provider} for transcription. Charges may apply.', { provider: name })
    id('transcribe').textContent = notes.clips || notes.track ? t('Resume transcription') : t('Transcribe with {provider}', { provider: name })
    showEstimate(notes.estimate, provider)
    id('transcribe').disabled = !ready || Boolean(job) || notes.estimate?.count === 0
    id('transcript-working').hidden = id('transcript-background').hidden = !busy
    showProgress(busy && progress)
    id('transcript-status').textContent = busy && progress ?
      progressText(notes) :
      t(message || (complete && !error ? (cues.length ? 'Processing complete' : 'No speech detected.') : ''))
    id('transcript-error').textContent = t(unavailable ?
      'This browser could not read a microphone track. You can still download the audio.' :
      error || (!busy && job ? 'A recording is already being processed.' : ''))
    id('transcript-output').hidden = !cues.length || busy && !complete
    id('transcript-partial').hidden = complete
    if (!id('transcript-output').hidden) showCues(cues)
    id('summary-start').hidden = busy || !complete || !cues.length || Boolean(summary)
    id('summary-disclosure').textContent = t('Send the transcript and speaker names to {provider} for a summary. Charges may apply.', { provider: name })
    id('summarize').textContent = t('Summarize with {provider}', { provider: name })
    id('summarize').disabled = !ready || Boolean(job)
    id('summary-output').hidden = !summary
    id('summary-text').textContent = summary
  }

  async function process(take, action) {
    if (!take || job) return
    const provider = selectedService()
    // Storage can change in another tab before its event is delivered.
    // Require a fresh click if the destination differs from the label.
    if (id('transcript-provider').textContent !== serviceName(provider)) return render()
    const isSummary = action === 'summary'
    const estimating = action === 'estimate'
    if (!estimating && !configured(provider)) return configure()
    const { notes, files } = take
    if (isSummary !== notes.complete || notes.summary) return
    const controller = new AbortController()
    const { signal } = controller
    job = { take, provider, controller }
    preview.pause()
    flash('')
    notes.estimating = estimating
    notes.busy = true
    notes.error = ''
    notes.message = isSummary ? 'Creating summary…' : ''
    notes.progress = null
    onProgress(take, t(notes.message))
    protect()
    render()
    id('transcript-stop').focus()
    try {
      if (isSummary) {
        const result = await summarize(provider, captions(notes.cues, 'txt'), signal)
        notes.summary = result
        notes.unsaved = true
      } else {
        const report = (current, total, within = 0) => {
          const fraction = Math.min(1, (current - 1 + within) / total)
          notes.progress = { fraction, current, total }
          const status = progressText(notes)
          onProgress(take, status)
          if (selected === take && dialog.open) {
            showProgress(notes.progress)
            if (id('transcript-status').textContent !== status) id('transcript-status').textContent = status
          }
        }
        if (estimating) notes.estimate = await estimateSpeech(files, notes, signal, report)
        else await transcribe(files, notes, provider, signal, report)
      }
      notes.message = estimating ? 'Estimate ready' : ''
    } catch (error) {
      notes.message = ''
      if (signal.aborted) notes.message = isSummary || estimating ? 'Processing stopped.' : 'Transcription stopped. You can resume from the last completed clip.'
      else if (error.name === 'EncodingError') notes.error = 'This browser could not read a microphone track. You can still download the audio.'
      else notes.error = error instanceof ServiceError ? error.message : 'The provider returned an unreadable response.'
    } finally {
      const refocus = document.activeElement === id('transcript-stop')
      notes.busy = notes.estimating = false
      job = null
      onProgress(take, '')
      if (!signal.aborted && (!dialog.open || selected !== take)) {
        notify(notes.error || (estimating ? 'Estimate ready' : isSummary ? 'Summary ready' : notes.cues.length ? 'Transcript ready' : 'No speech detected.'))
      }
      render()
      protect()
      if (dialog.open && selected === take && !services.open && (refocus || document.activeElement === document.body)) {
        id(notes.error ? 'transcript-settings' : 'transcript-status').focus({ preventScroll: true })
      }
    }
  }

  async function copyText(summary) {
    const take = selected
    flash('')
    try {
      await navigator.clipboard.writeText(summary ? take.notes.summary : captions(take.notes.cues, 'txt'))
      if (take === selected) flash(t('Copied'))
    } catch {
      if (take === selected) flash(t('Could not copy. Download the text instead.'))
    }
  }
  id('transcript-copy').onclick = () => copyText(false)
  id('summary-copy').onclick = () => copyText(true)

  function exportText(extension, summary = false) {
    const { notes, date } = selected
    const content = summary ? notes.summary : captions(notes.cues, extension)
    const name = date.toISOString().slice(0, 19).replaceAll(':', '-')
    const blob = new Blob([content], { type: extension === 'vtt' ? 'text/vtt;charset=utf-8' : 'text/plain;charset=utf-8' })
    download('room-to-meet-' + name + (summary ? '-summary.' : '-transcript.') + extension, blob)
    if (summary) notes.summarySaved = true
    else notes.saved = notes.cues.length
    notes.unsaved = notes.saved !== notes.cues.length || Boolean(notes.summary && !notes.summarySaved)
    protect()
  }
  id('transcript-srt').onclick = () => exportText('srt')
  id('transcript-vtt').onclick = () => exportText('vtt')
  id('transcript-text').onclick = () => exportText('txt')
  id('summary-download').onclick = () => exportText('txt', true)
  id('estimate').onclick = () => process(selected, 'estimate')
  id('transcribe').onclick = () => process(selected, 'transcribe')
  id('summarize').onclick = () => process(selected, 'summary')
  id('transcript-stop').onclick = () => job?.controller.abort()
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    selected = null
    preview.clear()
    search.value = ''
    flash('')
    renderedCount = 0
    cuesList.replaceChildren()
    id('summary-text').textContent = ''
  })
  window.addEventListener('meeting-languagechange', () => { renderedCount = 0; render() })
  window.addEventListener('storage', event => {
    if (event.key && !event.key.startsWith('ps-web-tools-meeting-ai-')) return
    if (job && !job.take.notes.estimating && !temporaryKey(job.provider) && (!event.key || event.key === 'ps-web-tools-meeting-ai-' + job.provider)) job.controller.abort()
    render()
  })
  window.addEventListener('pagehide', () => { job?.controller.abort(); preview.clear() })
  return {
    open(take) {
      selected = take
      take.notes ??= newTranscript()
      showDialogue('transcript-dialog')
      render()
      dialog.scrollTop = 0
    },
    discard(take) {
      if (job?.take === take) job.controller.abort()
      if (selected === take) dialog.close()
    },
  }
}
