import { t } from './i18n.js'
import { setupTranscripts } from './transcript-view.js'
import { openRecording, recordingDate } from './recording-import.js'
import { createPreview } from './recording-player.js'

const id = name => document.getElementById(name)
const downloadStarted = 'Download started. Check your downloads before closing this tab.'
const archiveError = 'This recording could not be opened. Choose the original ZIP downloaded from Room to Meet.'

export function recordingTime(ms) {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const prefix = minutes < 60 ? minutes : Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0')
  return prefix + ':' + String(seconds % 60).padStart(2, '0')
}

function download(name, blob) {
  const link = document.createElement('a')
  link.download = name
  link.href = URL.createObjectURL(blob)
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}

function element(tag, label) {
  const node = document.createElement(tag)
  if (label) node.textContent = t(label)
  return node
}

export function setupRecordingLibrary({ showDialogue, notify, isOwner }) {
  const dialog = id('recordings-dialog')
  const list = id('recordings-list')
  const takes = []
  const previews = new Map()
  let finalizing = 0, generation = 0, checking
  const transcripts = setupTranscripts({ showDialogue, download, protect, notify, onProgress: showProgress })

  function guard(event) {
    event.preventDefault()
    event.returnValue = true
  }
  function protect() {
    const unsaved = takes.some(take => !take.downloaded)
    const risk = isOwner() || finalizing || unsaved ||
      takes.some(take => take.packing || take.notes?.unsaved || take.notes?.busy)
    if (risk) window.addEventListener('beforeunload', guard)
    else window.removeEventListener('beforeunload', guard)
    id('record-unsaved').hidden = !unsaved
  }

  function showProgress(take, message) {
    const ui = previews.get(take)
    if (!ui) return
    const { status, progress } = ui
    progress.hidden = !message
    if (take.notes?.progress) progress.value = take.notes.progress.fraction
    else progress.removeAttribute('value')
    if (progress.getAttribute('aria-label') !== message) progress.setAttribute('aria-label', message)
    status.hidden = !message
    if (status.textContent !== message) status.textContent = message
  }

  function updateExport(take) {
    const ui = previews.get(take)
    if (!ui) return
    ui.meter.hidden = !take.packing
    ui.meter.value = take.fraction || 0
    const label = t(take.packing ? 'Cancel export' : 'Download ZIP')
    if (ui.zip.textContent !== label) ui.zip.textContent = label
    ui.feedback.textContent = t(take.feedback)
    ui.feedback.hidden = !take.feedback
  }

  function save(take, name, blob) {
    const stamp = take.date.toISOString().slice(0, 19).replaceAll(':', '-')
    download('room-to-meet-' + stamp + '-' + name, blob)
    // A browser can confirm that we requested the download, not that the
    // user kept the file. Leave the original available to download again.
    take.downloaded = true
    take.feedback = downloadStarted
    updateExport(take)
    protect()
  }

  async function exportAll(take) {
    if (take.packing) return take.packing.abort()
    if (take.archive) return save(take, 'tracks.zip', take.archive)
    const job = take.packing = new AbortController()
    take.feedback = 'Preparing ZIP…'
    take.fraction = 0
    protect()
    updateExport(take)
    try {
      const blob = await take.files.archive({
        signal: job.signal,
        progress(value) {
          const next = Math.floor(value * 100) / 100
          if (take.fraction !== next) {
            take.fraction = next
            updateExport(take)
          }
        },
      })
      job.signal.throwIfAborted()
      // Repeated downloads can now start directly in a tap on mobile.
      take.archive = blob
      save(take, 'tracks.zip', blob)
    } catch {
      take.feedback = job.signal.aborted ? 'ZIP export canceled.' : 'Could not prepare the ZIP. Download the mix instead.'
    } finally {
      take.packing = null
      updateExport(take)
      protect()
    }
  }

  function discard(take) {
    take.packing?.abort()
    transcripts.discard(take)
    previews.get(take)?.player.clear()
    previews.delete(take)
    takes.splice(takes.indexOf(take), 1)
  }

  function renderTake(take) {
    const { files, imported } = take
    const row = element('section')
    const heading = element('div')
    heading.className = 'take-heading'
    const title = element('h3')
    title.textContent = take.date.toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'medium' })
    const info = element('p')
    const size = (files.bytes / 1e6).toLocaleString(document.documentElement.lang, { maximumFractionDigits: 2 })
    info.textContent = [recordingTime(files.durationMs), t('Mic tracks ({count})', { count: files.count }), size + ' MB'].join(' · ')
    const label = element('div')
    label.append(title, info)
    heading.append(label)
    row.append(heading)
    if (imported) label.append(element('small', 'Opened from ZIP'))
    if (take.warning) {
      const warning = element('p', take.warning)
      warning.className = 'take-warning'
      row.append(warning)
    }

    function button(parent, name, caption, action, style = 'button button-secondary') {
      const b = element('button', caption)
      b.type = 'button'
      b.className = style
      b.dataset.record = name
      b.onclick = action
      parent.append(b)
      return b
    }

    const remove = button(heading, 'delete', imported ? 'Remove from list' : 'Delete', () => {
      player.pause()
      remove.hidden = true
      const confirmActions = element('div')
      confirmActions.className = 'take-confirm'
      if (imported) confirmActions.append(element('p', 'Your original ZIP will stay on your device.'))
      const cancel = button(confirmActions, 'cancel', 'Cancel', () => {
        confirmActions.remove()
        remove.hidden = false
        remove.focus()
      })
      button(confirmActions, 'confirm', imported ? 'Remove recording?' : 'Delete recording?', () => {
        discard(take)
        row.remove()
        refreshControls()
        if (!takes.length && !checking) dialog.close()
        else dialog.querySelector('[data-close]').focus()
      }, 'button button-danger')
      heading.after(confirmActions)
      cancel.focus()
    }, 'help-link')

    const select = element('select')
    select.setAttribute('aria-label', t('Audio track'))
    select.append(new Option(t('Meeting mix'), '0'))
    files.microphones.forEach(({ label }, i) => {
      const option = new Option(String(i + 1).padStart(2, '0') + ' · ' + label, String(i + 1))
      option.dir = 'auto'
      select.append(option)
    })
    const audio = element('audio')
    const playbackError = element('p')
    playbackError.setAttribute('role', 'alert')
    const player = createPreview(audio, message => { playbackError.textContent = message })
    select.onchange = () => {
      playbackError.textContent = ''
      const index = select.selectedIndex
      audio.setAttribute('aria-label', select.options[index].text)
      player.select(index ? files.microphones[index - 1] : files.mix)
    }
    select.onchange()
    row.append(select, audio, playbackError)
    const actions = element('div')
    actions.className = 'take-actions'
    button(actions, 'mix', 'Download mix', () => save(take, files.mix.name, files.mix.blob), 'button button-primary')
    const zip = button(actions, 'zip', 'Download ZIP', () => exportAll(take))
    zip.hidden = imported
    zip.title = t('The ZIP includes the mix, individual microphones and timing information.')
    const notes = button(actions, 'notes', 'Transcript and summary', () => {
      for (const ui of previews.values()) ui.player.pause()
      transcripts.open(take)
    })
    notes.setAttribute('aria-haspopup', 'dialog')
    const meter = element('progress')
    meter.setAttribute('aria-label', t('Preparing ZIP…'))
    const progress = element('progress')
    const feedback = element('p'), status = element('p')
    feedback.setAttribute('role', 'status')
    status.setAttribute('role', 'status')
    row.append(actions, meter, feedback, status, progress)
    previews.set(take, { player, feedback, status, meter, zip, progress })
    updateExport(take)
    showProgress(take, take.notes?.busy ? (take.notes.progress ?
      t('Transcribing microphone {current} of {total}', take.notes.progress) : t(take.notes.message)) : '')
    return row
  }

  function refreshControls() {
    id('entry-recordings').hidden = id('more-recordings').hidden = !takes.length
    id('record-empty').hidden = Boolean(takes.length)
    id('record-retention').hidden = !takes.length
    id('record-import').hidden = Boolean(checking)
    id('record-checking').hidden = !checking
    protect()
  }

  function releasePlayers() {
    for (const ui of previews.values()) ui.player.clear()
    previews.clear()
    list.replaceChildren()
  }

  function display() {
    releasePlayers()
    for (const take of takes) list.append(renderTake(take))
    refreshControls()
  }

  function open() {
    id('more-dialog').close()
    id('record-error').textContent = ''
    display()
    showDialogue('recordings-dialog')
    dialog.scrollTop = 0
  }

  function add(take) {
    takes.unshift(take)
    refreshControls()
    if (dialog.open) {
      list.prepend(renderTake(take))
      dialog.scrollTop = 0
    } else if (!document.querySelector('dialog[open]')) open()
    else notify('Audio recordings')
  }

  function finished(result, reason) {
    const previous = generation
    const date = new Date()
    finalizing++
    protect()
    void result.then(({ files, failed, shared }) => {
      if (previous !== generation) return
      if (!files) {
        if (failed || reason === 'error') notify('Could not record audio on this device.')
        return
      }
      date.setTime(date.getTime() - files.durationMs)
      const warning = failed || reason === 'error' ? 'Recording interrupted. Some audio may be missing.' :
        shared === false ? 'No microphone was shared during this recording.' : ''
      add({ files, date, warning })
    }).catch(() => notify('Could not record audio on this device.')).finally(() => {
      finalizing--
      protect()
    })
    if (reason === 'stopped') notify('Audio recording stopped.')
  }

  id('entry-recordings').onclick = id('more-recordings').onclick = id('settings-recordings').onclick = open
  id('record-import').onclick = () => id('record-file').click()
  id('record-import-cancel').onclick = () => checking?.abort()
  id('record-file').onchange = async event => {
    const file = event.target.files[0]
    event.target.value = ''
    if (!file || checking || !dialog.open) return
    const job = checking = new AbortController()
    id('record-error').textContent = ''
    const meter = id('record-import-progress')
    meter.value = 0
    refreshControls()
    id('record-import-cancel').focus()
    try {
      const files = await openRecording(file, {
        signal: job.signal,
        progress(value) { meter.value = value },
      })
      job.signal.throwIfAborted()
      add({ files, date: recordingDate(file), imported: true, downloaded: true })
      list.querySelector('select')?.focus()
    } catch {
      if (!job.signal.aborted) id('record-error').textContent = t(archiveError)
    } finally {
      if (checking === job) {
        checking = null
        refreshControls()
        if (dialog.open && !list.contains(document.activeElement)) id('record-import').focus()
      }
    }
  }

  dialog.addEventListener('close', () => {
    if (dialog.open) return
    checking?.abort()
    releasePlayers()
  })
  window.addEventListener('meeting-languagechange', () => { if (dialog.open) display() })
  window.addEventListener('pagehide', releasePlayers)
  refreshControls()
  return {
    protect, finished,
    hasAudio: () => Boolean(takes.length || finalizing),
    clear() {
      generation++
      checking?.abort()
      for (const take of [...takes]) discard(take)
      releasePlayers()
      refreshControls()
    },
  }
}
