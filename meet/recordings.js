import { setupTranscripts } from './transcript-view.js'
import { t } from './i18n.js'
import { canRecord } from './recording-audio.js'
import { createRecordingSession } from './recording-session.js'

const id = name => document.getElementById(name)
const time = ms => {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

function download(name, blob) {
  const a = document.createElement('a')
  a.download = name
  a.href = URL.createObjectURL(blob)
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}

export function setupRecordings({ view, getRun, getState, getMedia, showDialogue, notify }) {
  const bar = id('record-bar')
  const notice = id('record-notice')
  let announced, noticeTimer, presented
  const transcripts = setupTranscripts({ showDialogue, download, protect, notify, onProgress: showProgress })
  const takes = []
  let session, timer, finalizing = 0, generation = 0
  const startAllowed = (state = getState()) => state?.isOrganizer || getRun()?.invite.mode === 'open'
  function guard(event) {
    event.preventDefault()
    event.returnValue = true
  }
  function protect() {
    const risk = session?.status()?.role === 'owner' || finalizing || takes.some(take => !take.downloaded || take.notes?.unsaved || take.notes?.busy)
    if (risk) window.addEventListener('beforeunload', guard)
    else window.removeEventListener('beforeunload', guard)
  }

  function showProgress(take, message) {
    const rows = id('recordings-list').children
    const status = rows[takes.indexOf(take)]?.querySelector('[data-progress]')
    if (!status) return
    status.hidden = !message
    if (status.textContent !== message) status.textContent = message
  }

  function refreshList() {
    const list = id('recordings-list')
    const dialog = id('recordings-dialog')
    id('entry-recordings').hidden = id('more-recordings').hidden = !takes.length
    list.replaceChildren()
    if (!takes.length && dialog.open) dialog.close()
    for (const take of takes) {
      const { files } = take
      const row = document.createElement('section')
      const title = document.createElement('h3')
      title.textContent = take.date.toLocaleString(document.documentElement.lang)
      const detail = document.createElement('p')
      detail.textContent = [time(files.durationMs), t('Mic tracks ({count})', { count: files.count }),
        (files.bytes / 1e6).toFixed(2) + ' MB'].join(' · ')
      const progress = document.createElement('p')
      progress.dataset.progress = ''
      progress.hidden = true
      row.append(title, detail, progress)
      function action(name, label, click, primary = false) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'button ' + (primary ? 'button-primary' : 'button-secondary')
        button.dataset.record = name
        button.textContent = t(label)
        button.onclick = click
        row.append(button)
        return button
      }
      const save = (name, blob) => {
        download('room-to-meet-' + take.date.toISOString().slice(0, 19).replaceAll(':', '-') + '-' + name, blob)
        take.downloaded = true
        protect()
      }
      action('mix', 'Download mix', () => save(files.mix.name, files.mix.blob), true)
      const zip = action('zip', 'Download ZIP', async () => {
        if (take.packing) return
        take.packing = zip.disabled = true
        zip.textContent = t('Preparing ZIP…')
        id('record-error').textContent = ''
        try {
          const blob = await files.archive()
          if (takes.includes(take)) save('tracks.zip', blob)
        } catch {
          id('record-error').textContent = t('Could not prepare the ZIP. Download the mix instead.')
        } finally {
          take.packing = false
          if (zip.isConnected) {
            zip.disabled = false
            zip.textContent = t('Download ZIP')
          } else if (takes.includes(take)) refreshList()
        }
      })
      if (take.packing) {
        zip.disabled = true
        zip.textContent = t('Preparing ZIP…')
      }
      const transcript = action('notes', 'Transcript and summary', () => transcripts.open(take))
      transcript.setAttribute('aria-haspopup', 'dialog')
      const remove = action('delete', 'Delete', () => {
        remove.hidden = true
        const cancel = action('cancel', 'Cancel', () => {
          cancel.remove()
          confirm.remove()
          remove.hidden = false
          remove.focus()
        })
        const confirm = action('confirm', 'Delete recording?', () => {
          transcripts.discard(take)
          takes.splice(takes.indexOf(take), 1)
          refreshList()
          protect()
          if (dialog.open) dialog.querySelector('[data-close]').focus()
        })
        confirm.className = 'button button-danger'
        cancel.focus()
      })
      list.append(row)
      if (take.notes?.busy) showProgress(take, take.notes.progress ?
        t('Transcribing microphone {current} of {total}', take.notes.progress) : t(take.notes.message))
    }
  }

  function finished(result, reason) {
    const previous = generation
    const date = new Date()
    finalizing++
    protect()
    void result.then(({ files, failed }) => {
      if (previous !== generation) return
      if (files) {
        date.setTime(date.getTime() - files.durationMs)
        takes.unshift({ files, date })
        refreshList()
        if (!document.querySelector('dialog[open]')) showDialogue('recordings-dialog')
        else notify('Audio recordings')
      }
      if (failed || reason === 'error') {
        if (files) id('record-error').textContent = t('Recording interrupted. Some audio may be missing.')
        else notify('Could not record audio on this device.')
      }
    }).catch(() => notify('Could not record audio on this device.')).finally(() => {
      finalizing--
      protect()
    })
    if (reason === 'stopped') notify('Audio recording stopped.')
  }

  function tick() {
    session?.sync()
    const state = session?.status()
    if (state?.role === 'owner') id('record-time').textContent = time(state.elapsed)
  }

  function hideNotice() {
    clearTimeout(noticeTimer)
    if (notice.hidePopover && notice.matches(':popover-open')) notice.hidePopover()
    notice.hidden = true
  }

  function announce() {
    // Keep the announcement nonmodal. Give background tabs the full interval
    // on their return. The red status bar stays for the entire recording.
    clearTimeout(noticeTimer)
    if (!announced || document.hidden) return
    view.revealRecordingNotice()
    notice.hidden = false
    if (notice.showPopover && !notice.matches(':popover-open')) {
      try { notice.showPopover() }
      catch { notice.removeAttribute('popover') }
    }
    noticeTimer = setTimeout(hideNotice, 12000)
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(noticeTimer)
    else if (announced && (!notice.hidden || !presented)) {
      presented = true
      announce()
    }
  })
  id('record-dismiss').onclick = hideNotice
  id('record-leave').onclick = () => {
    hideNotice()
    id('leave-button').click()
  }

  function render() {
    const state = session?.status()
    if (state && id('record-dialog').open) id('record-dialog').close()
    protect()
    if (timer && !state) { clearInterval(timer); timer = null }
    if (state && !timer) timer = setInterval(tick, 1000)
    id('record-open').hidden = !session || !startAllowed() || Boolean(state)
    bar.hidden = !state
    if (!state) {
      hideNotice()
      if (announced && getRun() && !getRun().exiting) notify('Audio recording stopped.')
      announced = null
      return
    }
    const starting = state.phase === 'starting'
    bar.dataset.phase = state.phase
    id('record-excluded').hidden = !state.excluded
    id('record-time').hidden = state.role !== 'owner' || starting
    if (state.role === 'owner') id('record-time').textContent = time(state.elapsed)
    const label = starting ? t('Starting recording…') :
      state.role === 'owner' ? t('Recording audio') : t('{name} is recording audio', { name: state.name })
    id('record-status').textContent = label
    id('record-stop').textContent = t(starting ? 'Cancel' : 'Stop recording')
    if (state.role === 'guest') {
      id('record-who').textContent = label
      if (announced !== state.id) {
        announced = state.id
        presented = !document.hidden
        announce()
      }
    }
  }

  function bind(run, room) {
    const channel = room.makeAction('meeting-rec-v2')
    const current = peer => getRun() === run && !run.exiting && run.callRoom === room &&
      run.session.activeCall.room === room && run.session.activeCall.canShare(peer)
    const bound = createRecordingSession({
      getState, getMedia, changed: render, finished, openRoom: run.invite.mode === 'open',
      send(target, packet) {
        if (!current(target)) return
        void channel.send({ ...packet, sessionId: run.session.sessionId }, { target }).catch(() => {})
      },
    })
    session = bound
    run.callUnsubscribers.push(
      channel.onReceive(({ peerId, byteLength }) => byteLength <= 192 && current(peerId)),
      channel.onMessage((packet, { peerId }) => {
        if (current(peerId) && packet?.sessionId === run.session.sessionId) bound.receive(packet, peerId)
      }),
      () => {
        if (session === bound) session = null
        bound.close()
        if (id('record-dialog').open) id('record-dialog').close()
      },
    )
    render()
  }

  id('record-open').onclick = () => {
    id('more-dialog').close()
    if (!canRecord()) return notify('Could not record audio on this device.')
    showDialogue('record-dialog')
  }
  id('record-start').onclick = () => {
    id('record-dialog').close()
    id('record-error').textContent = ''
    try {
      if (session?.begin()) return
    } catch { /* A busy audio device can fail even after a successful format check. */ }
    notify('Could not record audio on this device.')
  }
  id('record-stop').onclick = () => session?.stop()
  id('entry-recordings').onclick = id('more-recordings').onclick = () => {
    id('more-dialog').close()
    showDialogue('recordings-dialog')
  }
  window.addEventListener('meeting-languagechange', () => { refreshList(); render() })
  return {
    bind,
    sync(state, media) {
      if (!session) return
      session.sync(state, media)
      id('record-open').hidden = !startAllowed(state) || Boolean(session.status())
    },
    hasAudio: () => Boolean(takes.length || finalizing),
    clear() {
      generation++
      for (const take of takes) transcripts.discard(take)
      takes.length = 0
      refreshList()
      protect()
    }
  }
}
