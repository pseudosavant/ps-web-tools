import { setupInputs, transcriptionFiles, estimateInputs } from './transcript-inputs.js'
import { createPreview } from './recording-player.js'
import { actionIcon, setupRecordingIcons } from './recording-icons.js'
import { indexCues, setupRecap, summaryText } from './recap.js'
import { languageName, locale, t } from './i18n.js'
import { configured, temporaryKey, selectedService, serviceName, saveService, removeKey, ServiceError, spellingHints, transcribeClip, summarize } from './ai-services.js'
import { parallelClips, transcriptSpeakers, speakerTurns, editCue, clean, possibleCrosstalk, estimatedPrice, captions, stamp, newTranscript, transcribe } from './transcript.js'
import { meetingArchive } from './meeting-archive.js'
import { prepareTranscript } from './transcript-layout.js'
import { clearPrivateField } from './privacy-tools.js'

const id = name => document.getElementById(name)

export function setupTranscripts({ showDialogue, download, protect, notify, onProgress, saveArchive }) {
  setupRecordingIcons()
  const services = id('services-dialog')
  const picker = id('ai-provider')
  let input = id('ai-key')
  const temporary = id('ai-temporary')
  const dialog = id('transcript-dialog')
  const feedback = id('transcript-feedback')
  const audio = id('transcript-audio')
  const preview = createPreview(audio, flash)
  const review = setupReview(audio, preview, showDialogue, () => {
    onProgress(selected, '')
    protect()
    render()
  })
  const inputs = setupInputs(id('transcript-inputs'), render)
  const parallel = id('parallel-clips')
  const include = id('include-summary')
  const options = id('transcript-options')
  const toggle = id('transcript-review')
  const reader = id('transcript-reader')
  const showReader = open => {
    reader.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
  }
  toggle.onclick = () => {
    if (!reader.hidden) preview.pause()
    showReader(reader.hidden)
    if (!reader.hidden && reader.getBoundingClientRect().bottom > dialog.getBoundingClientRect().bottom) {
      toggle.scrollIntoView({ block: 'start' })
    }
  }
  include.onchange = () => {
    if (selected && !selected.notes.busy) selected.notes.includeSummary = include.checked
    render()
  }
  const again = id('summary-again')
  let spellings = id('transcript-spellings')
  let replacing = false
  function clearHints() {
    if (spellings.value || options.open) spellings = clearPrivateField(spellings)
  }
  function termsValid() {
    const hints = spellingHints(spellings.value)
    return hints.length <= 12 && hints.every(term => term.length < 50 && !/[<>]/.test(term))
  }
  function updateSpellingError() {
    const invalid = !termsValid()
    id('spelling-error').hidden = !invalid
    spellings.setAttribute('aria-invalid', String(invalid))
    spellings.setAttribute('aria-describedby', invalid ? 'spelling-hint spelling-error' : 'spelling-hint')
    id('transcribe').disabled = invalid || !canTranscribe
  }
  options.oninput = updateSpellingError
  again.onclick = () => {
    replacing = !replacing
    render()
    if (replacing) {
      const send = id('summarize')
      const target = send.disabled ? id('transcript-settings') : send
      target.focus({ preventScroll: true })
      if (send.disabled) target.scrollIntoView({ block: 'start' })
      else id('summary-start').scrollIntoView({ block: 'nearest' })
    }
  }
  parallel.onchange = () => { if (selected) selected.notes.parallel = parallel.checked }
  let clearFeedback
  function flash(text) {
    clearTimeout(clearFeedback)
    feedback.textContent = text
    if (text) clearFeedback = setTimeout(() => { feedback.textContent = '' }, 5000)
  }
  let selected, job, canTranscribe = false

  function keyLabel() {
    input.removeAttribute('aria-invalid')
    id('ai-key-error').textContent = ''
    const tabOnly = temporary.checked
    id('ai-storage').hidden = tabOnly
    id('ai-temporary-hint').hidden = !tabOnly
    input.setAttribute('aria-describedby', 'ai-key-error ai-key-status ' + (tabOnly ? 'ai-temporary-hint' : 'ai-storage'))
    actionIcon(id('ai-save'), 'check', t(tabOnly ? 'Use key' :
      input.value.trim() || !configured(picker.value) ? 'Save key' : 'Use this provider'))
  }
  function resetKey() {
    input = clearPrivateField(input)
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
      if (error.invalidKey) input.setAttribute('aria-invalid', 'true')
      id('ai-key-error').textContent = t(error.message)
      input.focus()
    }
  }
  id('settings-ai').onclick = id('record-ai').onclick = id('transcript-settings').onclick = configure
  picker.onchange = resetKey
  temporary.onchange = keyLabel
  services.addEventListener('input', event => { if (event.target === input) keyLabel() })
  services.addEventListener('keydown', event => {
    if (event.target === input && event.key === 'Enter' && !event.isComposing) { event.preventDefault(); save() }
  })
  id('ai-save').onclick = save
  id('ai-forget').onclick = () => {
    try {
      removeKey(picker.value)
      if (job?.provider === picker.value && !job.take.notes.packing) job.controller.abort()
      resetKey()
      if (!configured(picker.value)) id('ai-key-status').textContent = t('Key removed.')
      input.focus()
    } catch (error) { id('ai-key-error').textContent = t(error.message) }
  }
  services.addEventListener('close', () => {
    if (!services.open) input = clearPrivateField(input)
    render()
  })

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

  function showEstimate(estimate, provider, countSelected) {
    id('transcript-estimate').hidden = Boolean(estimate)
    id('estimate').disabled = Boolean(job) || !countSelected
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
    if (notes.packing) return t('Preparing ZIP…')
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
    if (!summary) replacing = false
    id('transcript-take').textContent = date.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) +
      ' · ' + stamp(selected.files.durationMs)
    if (id('transcript-provider').textContent !== name || complete) clearHints()
    id('transcript-provider').textContent = name
    actionIcon(id('transcript-settings'), ready ? 'settings' : 'key', t(ready ? 'AI settings' : 'Add API key'))
    id('transcript-settings').className = ready ? 'button button-quiet button-small' : 'button button-primary'
    id('transcript-settings').disabled = busy
    id('transcript-start').hidden = busy || complete || unavailable
    id('transcript-service').hidden = busy || unavailable || complete && (!cues.length || summary && !replacing)
    const language = languageName()
    include.checked = notes.includeSummary !== false
    id('summary-language').hidden = !complete && !include.checked
    id('transcript-disclosure').textContent = !ready ? t('Adding a key sends nothing. You choose when to start.') : t(include.checked ?
      'Sends selected audio, the full transcript and speaker names to {provider}. Charges may apply.' :
      'Send speech clips from the selected microphones to {provider} for transcription. Charges may apply.', { provider: name })
    id('parallel-option').hidden = provider !== 'openai' || (notes.estimate?.count ?? Infinity) <= 1
    parallel.checked = notes.parallel !== false
    id('parallel-label').textContent = t('Send up to {count} clips at a time', { count: parallelClips })
    id('transcript-sent').hidden = !busy || complete || notes.estimating || notes.packing
    const resumable = Boolean(notes.clips || notes.track || notes.receipts?.size)
    id('transcript-save').hidden = !saveArchive || busy || (!resumable && !cues.length)
    id('meeting-archive').disabled = Boolean(job)
    id('transcript-verify').hidden = !notes.verify
    actionIcon(id('transcript-stop'), 'stop', t(notes.packing ? 'Cancel export' : 'Stop processing'))
    actionIcon(id('transcribe'), include.checked ? 'notes' : 'transcript', include.checked ?
      t(resumable ? 'Resume and summarize' : 'Transcribe and summarize') :
      resumable ? t('Resume transcription') : t('Transcribe with {provider}', { provider: name }))
    id('transcribe').setAttribute('aria-describedby', (include.checked ? 'summary-language ' : '') + 'transcript-disclosure estimate-result')
    const countSelected = complete ? 0 : inputs.render(selected)
    showEstimate(notes.estimate, provider, countSelected)
    // A stop can race the last successful response. Let the user finish
    // walking the local cursor even if no billable work remains.
    id('transcribe').hidden = !ready
    canTranscribe = countSelected > 0 && ready && !job && !notes.verify && (notes.estimate?.count !== 0 || resumable)
    updateSpellingError()
    id('transcript-working').hidden = id('transcript-background').hidden = !busy
    showProgress(busy && progress)
    const finished = !busy && complete && !message && !error && cues.length > 0
    id('transcript-status').classList.toggle('visually-hidden', finished)
    id('transcript-status').textContent = finished ? t(summary ? 'Summary ready' : 'Transcript ready') :
      busy && progress ? progressText(notes) : t(message || (complete && !error && !cues.length ? 'No speech detected.' : ''))
    id('transcript-error').textContent = t(unavailable ?
      'This browser could not read a microphone track. You can still download the audio.' :
      error || (!busy && job ? 'A recording is already being processed.' : ''))
    id('transcript-output').hidden = !cues.length || busy && !notes.packing
    id('transcript-downloads').hidden = !cues.length || busy && !complete
    id('transcript-partial').hidden = complete || id('transcript-output').hidden
    id('summary-download').hidden = !summary
    id('transcript-done').hidden = busy || !complete && !cues.length
    toggle.hidden = !complete
    if (!complete) showReader(true)
    if (!id('transcript-output').hidden) review.render(selected)
    again.disabled = Boolean(job)
    if (replacing && !busy) again.textContent = t('Cancel')
    else actionIcon(again, 'refresh', t('Regenerate'))
    again.setAttribute('aria-expanded', String(replacing && !busy))
    id('summary-start').hidden = busy || !complete || !cues.length || Boolean(summary && !replacing)
    id('summary-language').textContent = t('Summary language · {language}', { language })
    id('summary-replace').hidden = !summary
    id('summarize').setAttribute('aria-describedby', 'summary-language summary-disclosure' + (summary ? ' summary-replace' : ''))
    id('summary-disclosure').textContent = t('Send the transcript and speaker names to {provider} for a summary. Charges may apply.', { provider: name })
    actionIcon(id('summarize'), 'notes', t('Summarize with {provider}', { provider: name }))
    id('summarize').hidden = !ready
    id('summarize').disabled = !ready || Boolean(job) || id('summary-start').hidden
    const primary = id('summary-start').hidden && id('transcript-start').hidden
    id('transcript-srt').className = primary ? 'button button-primary' : 'button button-secondary'
  }

  async function process(take, action) {
    if (!take || job) return
    const provider = selectedService()
    // Storage can change in another tab before its event is delivered.
    // Require a fresh click if the destination differs from the label.
    const packing = action === 'archive'
    if (!packing && id('transcript-provider').textContent !== serviceName(provider)) return render()
    const isSummary = action === 'summary'
    const estimating = action === 'estimate'
    if (!packing && !estimating && !configured(provider)) return configure()
    const { notes, files } = take
    if (!packing && (isSummary !== notes.complete || isSummary && (!notes.cues.length || notes.summary && !replacing))) return
    if (action === 'transcribe' && (!canTranscribe || notes.verify || !termsValid())) return
    const combined = action === 'transcribe' && notes.includeSummary !== false
    const language = locale()
    let summarizing = isSummary
    let layout
    if (!isSummary && (notes.excluded?.size || 0) >= files.microphones.length) return
    const controller = new AbortController()
    const { signal } = controller
    const hints = action === 'transcribe' ? spellingHints(spellings.value) : []
    job = { take, provider, controller }
    preview.pause()
    flash('')
    notes.estimating = estimating
    notes.packing = packing
    notes.busy = true
    notes.error = ''
    notes.message = packing ? 'Preparing ZIP…' : isSummary ? 'Creating summary…' : ''
    notes.progress = null
    onProgress(take, t(notes.message))
    protect()
    render()
    id('transcript-stop').focus()
    try {
      if (packing) {
        const blob = await meetingArchive(take, {
          signal,
          progress(fraction) {
            notes.progress = { fraction }
            onProgress(take, progressText(notes))
            if (selected === take && dialog.open) showProgress(notes.progress)
          },
        })
        signal.throwIfAborted()
        saveArchive(take, blob)
        notes.saved = notes.cues.length
        notes.summarySaved = Boolean(notes.summary)
        notes.unsaved = false
      } else if (!isSummary) {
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
        if (estimating) {
          notes.estimate = await estimateInputs(take, signal, report)
          notes.verify = false
        } else await transcribe(transcriptionFiles(take), notes, provider, signal, report, undefined,
          (service, clip, abort) => transcribeClip(service, clip, abort, hints))
      }
      // Keep the completed transcript independently usable, even if the
      // second request fails. Never follow a changed destination or locale.
      if (isSummary || combined && notes.complete && notes.cues.length) {
        summarizing = true
        if (selected === take && combined) showReader(false)
        signal.throwIfAborted()
        if (selectedService() !== provider || locale() !== language) {
          throw new ServiceError('Settings changed. Review the provider and language before summarizing.')
        }
        if (combined) {
          notes.progress = null
          notes.message = 'Creating summary…'
          onProgress(take, t(notes.message))
          if (selected === take) render()
        }
        layout = prepareTranscript(notes.cues, files.gaps)
        let phrases
        const result = await summarize(provider, layout.input(), signal, value => { phrases = value }, layout.sourceTime)
        signal.throwIfAborted()
        const rows = layout.layout(phrases)
        if (rows !== notes.cues) notes.saved = 0
        notes.cues = rows
        notes.summary = result
        notes.summarySaved = false
        if (selected === take) {
          replacing = false
          showReader(false)
        }
        notes.unsaved = true
      }
      notes.message = packing ? 'Download started. Check your downloads before closing this tab.' : estimating ? 'Estimate ready' : ''
    } catch (error) {
      notes.message = ''
      if (packing) {
        if (signal.aborted) notes.message = 'ZIP export canceled.'
        else notes.error = 'Could not prepare the ZIP. Download the mix instead.'
      } else if (signal.aborted) notes.message = summarizing || estimating ? 'Processing stopped.' : 'Transcription stopped. You can resume from the last completed clip.'
      else if (error.name === 'EncodingError') notes.error = 'This browser could not read a microphone track. You can still download the audio.'
      else notes.error = error instanceof ServiceError ? error.message : 'The provider returned an unreadable response.'
    } finally {
      // No summary requested, stopped, or failed. Local formatting needs no
      // further upload. A failed regeneration keeps the previous layout.
      if (action === 'transcribe' && notes.complete && notes.cues.length && !notes.summary) {
        notes.cues = (layout || prepareTranscript(notes.cues, files.gaps)).layout()
      }
      const refocus = document.activeElement === id('transcript-stop')
      notes.busy = notes.packing = notes.estimating = false
      job = null
      onProgress(take, '')
      if (!signal.aborted && (!dialog.open || selected !== take)) {
        notify(notes.error || notes.message || (summarizing ? 'Summary ready' : notes.cues.length ? 'Transcript ready' : 'No speech detected.'))
      }
      render()
      protect()
      if (dialog.open && selected === take && !services.open && (refocus || document.activeElement === document.body)) {
        if (summarizing && notes.summary && !notes.error && !signal.aborted) {
          id('summary-heading').focus({ preventScroll: true })
          dialog.scrollTop = 0
        } else if (action === 'transcribe' && notes.complete && notes.cues.length && !notes.error) {
          id('transcript-srt').focus({ preventScroll: true })
          dialog.scrollTop = 0
        } else if (notes.error) {
          const target = summarizing && !id('summarize').hidden ? 'summarize' : 'transcript-settings'
          id(target).focus({ preventScroll: true })
          id('transcript-error').scrollIntoView({ block: 'nearest' })
        } else id('transcript-status').focus({ preventScroll: true })
      }
    }
  }

  async function copyText(summary) {
    const take = selected
    flash('')
    try {
      await navigator.clipboard.writeText(summary ? summaryText(take.notes.summary) : captions(take.notes.cues, 'txt', take.files.gaps))
      if (take === selected) flash(t('Copied'))
    } catch {
      if (take === selected) flash(t('Could not copy. Download the text instead.'))
    }
  }
  id('transcript-copy').onclick = () => copyText(false)
  id('summary-copy').onclick = () => copyText(true)

  function exportText(summary) {
    const { notes, date } = selected
    const content = summary ? summaryText(notes.summary) : captions(notes.cues, 'srt', selected.files.gaps)
    const name = date.toISOString().slice(0, 19).replaceAll(':', '-')
    const blob = new Blob([content], { type: summary ? 'text/plain;charset=utf-8' : 'application/x-subrip;charset=utf-8' })
    download('room-to-meet-' + name + (summary ? '-summary.txt' : '-transcript.srt'), blob)
    if (summary) notes.summarySaved = true
    else notes.saved = notes.cues.length
    notes.unsaved = notes.saved !== notes.cues.length || Boolean(notes.summary && !notes.summarySaved)
    protect()
  }
  id('transcript-srt').onclick = () => exportText(false)
  id('summary-download').onclick = () => exportText(true)
  id('estimate').onclick = () => process(selected, 'estimate')
  id('meeting-archive').onclick = () => process(selected, 'archive')
  id('transcribe').onclick = () => process(selected, 'transcribe')
  id('summarize').onclick = () => process(selected, 'summary')
  id('transcript-stop').onclick = () => job?.controller.abort()
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    selected = null
    clearHints()
    replacing = false
    inputs.clear()
    review.clear()
    flash('')
  })
  window.addEventListener('meeting-languagechange', render)
  window.addEventListener('storage', event => {
    if (event.key && !event.key.startsWith('ps-web-tools-meeting-ai-')) return
    if (job && !job.take.notes.estimating && !job.take.notes.packing && !temporaryKey(job.provider) && (!event.key || event.key === 'ps-web-tools-meeting-ai-' + job.provider)) job.controller.abort()
    render()
  })
  window.addEventListener('pagehide', () => { job?.controller.abort(); preview.clear() })
  return {
    open(take) {
      clearHints()
      replacing = false
      selected = take
      take.notes ??= newTranscript()
      options.open = false
      id('transcript-save').open = false
      showReader(!take.notes.complete || !take.notes.summary && take.notes.includeSummary === false)
      showDialogue('transcript-dialog')
      render()
      dialog.scrollTop = 0
      id('summary-text').scrollTop = 0
    },
    discard(take) {
      if (job?.take === take) job.controller.abort()
      if (selected === take) dialog.close()
    },
  }
}

// Search covers the entire transcript. Only the current page needs buttons,
// accessible descriptions and layout. Copy and downloads use the original cues.
function setupReview(audio, preview, showDialogue, changed) {
  const search = id('transcript-search')
  const speaker = id('transcript-speaker')
  const micOnly = id('mic-only')
  const list = id('transcript-cues')
  const previous = id('transcript-prev')
  const next = id('transcript-next')
  const page = id('transcript-page')
  const current = id('transcript-current')
  const edit = id('transcript-edit')
  const editor = id('edit-line-dialog')
  let name = id('edit-line-speaker')
  let line = id('edit-line-text')
  const save = id('edit-line-save')
  const clock = document.createElement('bdi')
  clock.dir = 'ltr'
  const recap = setupRecap(audio, { playAt: ms => listen(ms), pause: preview.pause })
  const pageSize = 96
  let take, timeline, anchors, tracks, language, renderedCount, renderedCues
  let source, isolated, started = false
  let matches = [], buttons = [], marked = new Set()
  let first = 0, here = -1, editing = false, correcting, timeQuery

  function validate() {
    if (!correcting) return
    const proposed = clean(name.value)
    const duplicate = proposed !== correcting.speaker && tracks.has(proposed)
    id('edit-line-conflict').hidden = !duplicate
    name.setAttribute('aria-invalid', String(duplicate))
    const text = clean(line.value)
    save.disabled = duplicate || !proposed || !text || proposed === correcting.speaker && text === correcting.text
  }
  function correct(cue) {
    if (!take.notes.complete || take.notes.busy) return
    preview.pause()
    correcting = cue
    name.value = cue.speaker
    line.value = cue.text
    id('edit-line-time').textContent = stamp(cue.start)
    id('edit-line-warning').hidden = !take.notes.summary
    validate()
    showDialogue('edit-line-dialog')
  }
  editor.addEventListener('input', validate)
  save.onclick = () => {
    if (!correcting || !take || !editor.open) return
    const cue = correcting
    const original = cue.speaker
    if (!editCue(take, cue, name.value, line.value)) return
    editor.close()
    if (isolated === original) isolated = cue.speaker
    take.notes.message = take.notes.error = ''
    renderedCount = null
    const filtered = speaker.value === original
    changed()
    if (filtered) {
      speaker.value = cue.speaker
      filter()
    }
    const index = matches.findIndex(row => (row.parts?.[0] || row) === (cue.parts?.[0] || cue))
    if (index >= 0) focusLine(index)
    else search.focus()
  }
  editor.addEventListener('close', () => {
    if (editor.open) return
    correcting = null
    name = clearPrivateField(name)
    line = clearPrivateField(line)
    id('edit-line-time').textContent = ''
  })
  edit.onclick = () => {
    editing = !editing
    edit.setAttribute('aria-pressed', String(editing))
    const top = list.scrollTop
    showPage(Math.floor(first / pageSize))
    list.scrollTop = top
  }

  function playhead() {
    return Math.round(audio.currentTime * 1000) + (source?.offsetMs || 0)
  }

  // The player clock is local to the selected track. Highlight every voice
  // heard in the mix, but never change the reader's page, scroll or focus.
  function sync() {
    const ms = playhead()
    const active = started && !audio.ended ? timeline.at(ms, isolated) : []
    if (isolated && source.offsetMs && Number.isFinite(ms)) {
      const time = stamp(ms)
      if (time !== clock.textContent) clock.textContent = time
    }
    const updated = new Set()
    here = -1
    for (const cue of active) {
      const index = matches.indexOf(cue)
      if (index >= 0) {
        here = index
        const button = buttons[index - first]
        if (button) updated.add(button)
      }
    }
    if (active.length && !isolated && recap.citations.size) {
      for (const part of anchors === timeline ? active : anchors.at(ms)) {
        for (const citation of recap.citations.get(part.start) || []) updated.add(citation)
      }
    }
    for (const button of marked) if (!updated.has(button)) button.removeAttribute('aria-current')
    for (const button of updated) if (!marked.has(button)) button.setAttribute('aria-current', 'time')
    marked = updated
    current.disabled = here < 0
  }
  audio.addEventListener('play', () => { started = Boolean(source); sync() })
  audio.addEventListener('seeking', () => { started = Boolean(source); sync() })
  audio.addEventListener('timeupdate', sync)
  audio.addEventListener('ended', sync)

  function listen(ms, name) {
    const mic = name && tracks.get(name)
    const track = mic || take.files.mix
    if (track !== source) started = false
    source = track
    isolated = mic ? name : null
    audio.setAttribute('aria-label', mic ? name : t('Meeting mix'))
    preview.select(track, take.files.durationMs)
    const hint = id('transcript-listen')
    hint.textContent = mic ? t('Microphone · {name}', { name }) : t('Select a timestamp to listen to the mix.')
    if (mic && track.offsetMs) {
      clock.textContent = stamp(ms ?? playhead())
      hint.append(' · ' + t('Recording time') + ' ', clock)
    }
    if (ms !== undefined) return preview.playAt(ms - (track.offsetMs || 0))
  }
  micOnly.onchange = () => {
    if (micOnly.checked || !isolated) return
    const ms = playhead()
    if (audio.paused) {
      listen()
      audio.currentTime = ms / 1000
      started = true
      sync()
    } else void listen(ms)
  }

  function showPage(number) {
    first = number * pageSize
    page.selectedIndex = number
    const focused = document.activeElement
    previous.disabled = !first
    next.disabled = first + pageSize >= matches.length
    if ((focused === previous || focused === next) && focused.disabled) page.focus({ preventScroll: true })
    buttons = []
    const content = document.createDocumentFragment()
    const groupSize = 24
    let group
    for (let i = first; i < Math.min(first + pageSize, matches.length); i++) {
      if ((i - first) % groupSize === 0) {
        group = document.createElement('div')
        group.style.setProperty('--cue-count', Math.min(groupSize, matches.length - i))
        content.append(group)
      }
      const cue = matches[i]
      const row = document.createElement('p')
      const time = document.createElement('button')
      time.type = 'button'
      time.tabIndex = i === first ? 0 : -1
      const jump = timeQuery && cue.parts?.find(part => stamp(part.start) === timeQuery)
      time.dataset.cue = jump ? jump.start : cue.start
      time.dir = 'ltr'
      time.textContent = jump ? timeQuery : stamp(cue.start)
      time.setAttribute('aria-label', t('Play from {time}', { time: time.textContent }) + ' · ' + cue.speaker)
      buttons.push(time)
      const who = document.createElement('bdi')
      who.textContent = cue.speaker
      const text = document.createElement('span')
      text.dir = 'auto'
      text.id = 'transcript-line-' + i
      text.textContent = cue.text
      time.setAttribute('aria-describedby', text.id)
      row.append(time, ' ', who, ' ', text)
      if (editing) {
        const button = document.createElement('button')
        button.type = 'button'
        button.tabIndex = time.tabIndex
        button.className = 'button button-quiet edit-line'
        button.setAttribute('aria-haspopup', 'dialog')
        button.setAttribute('aria-describedby', text.id)
        button.textContent = t('Edit')
        button.setAttribute('aria-label', t('Edit') + ' · ' + time.textContent + ' · ' + cue.speaker)
        button.onclick = () => correct(cue)
        row.append(button)
      }
      group.append(row)
    }
    list.replaceChildren(content)
    list.scrollTop = 0
    sync()
  }

  function filter() {
    const found = timeline.filter(speaker.value, search.value)
    const count = id('transcript-count')
    count.hidden = !speaker.value && !search.value.trim()
    count.textContent = count.hidden ? '' : t({ one: '{count} match', other: '{count} matches' }, { count: found.length })
    id('transcript-nav').hidden = !found.length || count.hidden && found.length <= 5
    // Typing more characters often leaves the same results on screen.
    const time = /^\d{2,}:\d\d:\d\d$/.test(search.value.trim()) ? search.value.trim() : ''
    if (time === timeQuery && !first && found.length && found.length === matches.length && found.every((cue, i) => matches[i] === cue)) return
    timeQuery = time
    matches = found
    id('transcript-skip').hidden = list.hidden = !matches.length
    id('transcript-no-match').hidden = Boolean(matches.length)
    const total = Math.ceil(matches.length / pageSize)
    id('transcript-pages').hidden = total < 2
    const options = document.createDocumentFragment()
    const number = new Intl.NumberFormat(language)
    for (let i = 0; total > 1 && i < total; i++) {
      const label = number.format(i + 1) + '/' + number.format(total) + ' · ' + stamp(matches[i * pageSize].start)
      options.append(new Option(label, i))
    }
    page.replaceChildren(options)
    showPage(0)
  }

  function focusLine(index) {
    if (!matches.length || index < 0) return
    index = Math.min(index, matches.length - 1)
    if (index < first || index >= first + pageSize) showPage(Math.floor(index / pageSize))
    const button = buttons[index - first]
    button.focus({ preventScroll: true })
    button.scrollIntoView({ block: 'nearest' })
  }
  speaker.onchange = search.oninput = filter
  page.onchange = () => showPage(page.selectedIndex)
  previous.onclick = () => showPage(page.selectedIndex - 1)
  next.onclick = () => showPage(page.selectedIndex + 1)
  current.onclick = () => focusLine(here)
  id('transcript-skip').onclick = () => {
    const region = id('transcript-save')
    if (!region.hidden) region.querySelector('summary').focus()
    else if (!id('transcript-done').hidden) id('transcript-done').querySelector('button').focus()
    else id('transcript-stop').focus()
  }
  list.onclick = event => {
    const index = buttons.indexOf(event.target)
    if (index < 0) return
    const cue = matches[first + index]
    void listen(Number(event.target.dataset.cue), micOnly.checked && cue.speaker)
  }
  list.addEventListener('focusin', event => {
    const time = event.target.closest('p')?.firstElementChild
    if (!buttons.includes(time)) return
    const previous = buttons.find(button => !button.tabIndex)
    if (previous === time) return
    if (previous) {
      previous.tabIndex = -1
      if (editing) previous.parentElement.lastElementChild.tabIndex = -1
    }
    time.tabIndex = 0
    if (editing) time.parentElement.lastElementChild.tabIndex = 0
  })
  search.onkeydown = list.onkeydown = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const index = first + buttons.indexOf(event.target.closest('p')?.firstElementChild)
    const last = matches.length - 1
    const actions = event.target === search ? { Enter: 0, ArrowDown: 0, ArrowUp: last } : {
      ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: last,
      PageUp: Math.max(0, index - pageSize), PageDown: index + pageSize,
    }
    if (!Object.hasOwn(actions, event.key)) return
    event.preventDefault()
    focusLine(actions[event.key])
  }

  function render(recording) {
    if (take !== recording) {
      if (take) clear()
      take = recording
    }
    const { cues } = take.notes
    edit.hidden = !take.notes.complete
    edit.disabled = Boolean(take.notes.busy)
    if (editing && take.notes.busy) {
      editing = false
      edit.setAttribute('aria-pressed', 'false')
      renderedCount = null
    }
    recap.render(take)
    if (renderedCues === cues && renderedCount === cues.length && language === document.documentElement.lang) return sync()
    renderedCues = cues
    renderedCount = cues.length
    language = document.documentElement.lang
    const turns = speakerTurns(cues, take.files.gaps)
    timeline = indexCues(turns, language)
    anchors = turns.length === cues.length ? timeline : indexCues(cues, language)
    const mics = take.files.microphones || []
    tracks = new Map(transcriptSpeakers(take).map((name, i) => [name, mics[i]]))
    id('mic-only-option').hidden = tracks.size < 2
    id('transcript-bleed').hidden = timeline.names.size < 2 || !possibleCrosstalk(cues)
    listen(undefined, isolated)
    const selected = speaker.value
    speaker.replaceChildren(new Option(t('All speakers'), ''))
    for (const name of timeline.names) {
      const option = new Option(name, name)
      option.dir = 'auto'
      speaker.append(option)
    }
    speaker.hidden = timeline.names.size < 2
    if (!speaker.hidden && timeline.names.has(selected)) speaker.value = selected
    matches = []
    filter()
  }

  function clear() {
    if (editor.open) editor.close()
    editing = false
    edit.setAttribute('aria-pressed', 'false')
    started = micOnly.checked = false
    take = timeline = anchors = tracks = source = isolated = renderedCount = renderedCues = null
    preview.clear()
    search.value = id('transcript-count').textContent = id('transcript-listen').textContent = ''
    audio.setAttribute('aria-label', t('Meeting mix'))
    speaker.replaceChildren()
    page.replaceChildren()
    list.replaceChildren()
    matches = []
    buttons = []
    marked.clear()
    recap.render()
  }
  return { render, clear }
}
