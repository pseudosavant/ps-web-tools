import { listRecoveries, recoverRecording, deleteRecovery, clearRecoveries } from './recording-recovery.js'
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
  let snapshots = [], refreshId = 0
  const hasAudio = () => Boolean(takes.length || snapshots.length || finalizing)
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
    const data = take.snapshot ? snapshots : takes
    const index = data.indexOf(take)
    if (index >= 0) data.splice(index, 1)
  }

  function renderTake(take) {
    const { files, imported, recoveryId, snapshot } = take
    let player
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
    if (take.deleting) {
      const status = element('p', 'Deleting recovery copy…')
      status.setAttribute('role', 'status')
      row.append(status)
      return row
    }
    if (recoveryId && !take.copyMissing) label.append(element('small', 'Recovery copy'))
    if (imported) label.append(element('small', 'Opened from ZIP'))
    if (files.gaps?.length) {
      const warning = element('p')
      warning.className = 'take-warning'
      const omittedMs = files.gaps.reduce((total, gap) => total + (gap.durationMs || 0), 0)
      warning.textContent = omittedMs ? t('Recording paused. Missing audio · {time}', {
        time: recordingTime(Math.ceil(omittedMs / 1000) * 1000),
      }) : t('Recording interrupted. Some audio may be missing.')
      row.append(warning)
    } else if (take.warning) {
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
      player?.pause()
      if (restore) restore.disabled = true
      remove.hidden = true
      const confirmActions = element('div')
      confirmActions.className = 'take-confirm'
      if (recoveryId && !snapshot && !take.copyMissing) confirmActions.append(element('p', 'This also deletes the recovery copy on this device.'))
      if (imported) confirmActions.append(element('p', 'Your original ZIP will stay on your device.'))
      const cancel = button(confirmActions, 'cancel', 'Cancel', () => {
        confirmActions.remove()
        if (restore) restore.disabled = false
        remove.hidden = false
        remove.focus()
      })
      const confirm = button(confirmActions, 'confirm', imported ? 'Remove recording?' : 'Delete recording?', async () => {
        if (recoveryId) {
          // Removing a long recovery copy can take many seconds. Stop any
          // background uploads and export immediately on confirmation.
          take.packing?.abort()
          transcripts.discard(take)
          refreshId++
          take.deleting = true
          id('record-error').textContent = ''
          const status = element('p')
          status.setAttribute('role', 'status')
          status.tabIndex = -1
          row.replaceChildren(heading, status)
          status.textContent = t('Deleting recovery copy…')
          status.focus()
          try { await deleteRecovery(recoveryId) }
          catch {
            take.deleting = false
            id('record-error').textContent = t('Could not delete the recovery copy. Try again.')
            if (dialog.open) {
              display()
              dialog.querySelector('[data-close]').focus()
            }
            return
          }
        }
        discard(take)
        if (dialog.open && !row.isConnected) display()
        else row.remove()
        refreshControls()
        if (!hasAudio() && !checking) dialog.close()
        else dialog.querySelector('[data-close]').focus()
      }, 'button button-danger')
      heading.after(confirmActions)
      cancel.focus()
    }, 'button button-quiet button-small')

    let restore
    if (snapshot) {
      const meter = element('progress')
      const status = element('p')
      status.setAttribute('role', 'status')
      meter.setAttribute('aria-label', t('Restoring audio…'))
      meter.hidden = true
      restore = button(row, 'restore', 'Restore audio', async () => {
        if (take.restoring) return take.restoring.abort()
        const job = take.restoring = new AbortController()
        refreshId++
        remove.disabled = true
        status.textContent = t('Restoring audio…')
        restore.textContent = t('Cancel')
        meter.value = 0
        meter.hidden = false
        id('record-error').textContent = ''
        try {
          const result = await recoverRecording(recoveryId, {
            signal: job.signal,
            progress(value) { meter.value = value },
          })
          job.signal.throwIfAborted()
          if (!snapshots.includes(take) || !dialog.open) return
          const loaded = { ...result, warning: take.warning }
          const replacement = renderTake(loaded)
          discard(take)
          takes.unshift(loaded)
          const focused = row.contains(document.activeElement)
          row.replaceWith(replacement)
          if (focused) replacement.querySelector('select')?.focus()
          refreshControls()
        } catch {
          if (!job.signal.aborted) {
            id('record-error').textContent = t('Could not restore audio. The copy may have expired or been deleted.')
          }
        } finally {
          if (take.restoring === job) take.restoring = null
          remove.disabled = false
          restore.textContent = t('Restore audio')
          status.textContent = ''
          meter.hidden = true
        }
      })
      row.append(status, meter)
      return row
    }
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
    player = createPreview(audio, message => { playbackError.textContent = message })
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
    zip.hidden = Boolean(imported || !files.count)
    zip.title = t('The ZIP includes the mix, individual microphones and timing information.')
    const notes = button(actions, 'notes', 'Transcript and summary', () => {
      for (const ui of previews.values()) ui.player.pause()
      transcripts.open(take)
    })
    notes.hidden = !files.count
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
      t(take.notes.estimating ? 'Checking microphone {current} of {total} on this device' :
        'Transcribing microphone {current} of {total}', take.notes.progress) : t(take.notes.message)) : '')
    return row
  }

  function refreshControls() {
    const available = Boolean(takes.length || snapshots.length)
    id('entry-recordings').hidden = id('more-recordings').hidden = !available
    id('record-empty').hidden = available
    const recovery = snapshots.length > 0 || takes.some(take => take.recoveryId && !take.copyMissing)
    id('record-retention').hidden = !available || recovery
    id('recovery-retention').hidden = !recovery
    id('record-import').hidden = Boolean(checking)
    id('record-checking').hidden = !checking
    protect()
  }

  function cancelRestores() {
    for (const take of snapshots) {
      take.restoring?.abort()
      take.restoring = null
    }
  }

  function releasePlayers() {
    cancelRestores()
    for (const ui of previews.values()) ui.player.clear()
    previews.clear()
    list.replaceChildren()
  }

  function display() {
    releasePlayers()
    for (const take of [...takes, ...snapshots]) list.append(renderTake(take))
    refreshControls()
  }

  // Read only the index on entry. Fetch microphone data only on request.
  async function refreshSnapshots() {
    // Listing skips locked copies. Never hide a restore in progress.
    if (snapshots.some(take => take.restoring || take.deleting) || takes.some(take => take.deleting)) return
    const revision = ++refreshId
    try {
      const entries = await listRecoveries()
      if (revision !== refreshId) return
      // A copy can expire or be removed by another tab. Never discard the
      // live take, its notes or a user's download just because the copy left.
      const saved = new Set(entries.map(entry => entry.id))
      let changed = false
      for (const take of takes) {
        if (!take.recoveryId) continue
        const missing = !saved.has(take.recoveryId)
        if (missing !== Boolean(take.copyMissing)) changed = true
        take.copyMissing = missing
      }
      const known = new Set(takes.map(take => take.recoveryId))
      const next = entries.filter(entry => !known.has(entry.id)).map(entry => ({
        snapshot: true, recoveryId: entry.id, date: entry.date, files: entry,
        warning: entry.interrupted ? 'Recording interrupted. Some audio may be missing.' : '',
      }))
      if (!changed && next.length === snapshots.length && next.every((item, i) => item.recoveryId === snapshots[i].recoveryId)) return
      snapshots = next
      if (dialog.open) display()
      else refreshControls()
    } catch {
      if (dialog.open && revision === refreshId) {
        id('record-error').textContent = t('Could not check this browser for recovery copies.')
      }
    }
  }

  function open() {
    id('more-dialog').close()
    id('record-error').textContent = ''
    display()
    showDialogue('recordings-dialog')
    void refreshSnapshots()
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
    void result.then(({ files, failed, shared, recoveryId, interrupted }) => {
      if (previous !== generation) {
        if (recoveryId) return deleteRecovery(recoveryId)
        return
      }
      if (!files) {
        if (failed || reason === 'error') notify('Could not record audio on this device.')
        return
      }
      const skipped = files.gaps?.reduce((total, gap) => total + (gap.durationMs || 0), 0) || 0
      date.setTime(date.getTime() - files.durationMs - skipped)
      const warning = failed || interrupted || reason === 'error' ? 'Recording interrupted. Some audio may be missing.' :
        shared === false ? 'No microphone was shared during this recording.' : ''
      if (recoveryId && snapshots.some(entry => entry.recoveryId === recoveryId)) {
        snapshots = snapshots.filter(entry => entry.recoveryId !== recoveryId)
        if (dialog.open) display()
      }
      add({ files, date, warning, recoveryId })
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
  void refreshSnapshots()
  return {
    protect, finished, hasAudio,
    async clear() {
      generation++
      refreshId++
      cancelRestores()
      snapshots = []
      checking?.abort()
      for (const take of [...takes]) discard(take)
      releasePlayers()
      refreshControls()
      try {
        await clearRecoveries()
        return true
      } catch {
        void refreshSnapshots()
        return false
      }
    },
  }
}
