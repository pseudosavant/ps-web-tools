import { supportsRecovery } from './recording-recovery.js'
import { setupRecordingLibrary, recordingTime as time } from './recording-library.js'
import { t } from './i18n.js'
import { canRecord, recordingInput } from './recording-audio.js'
import { createRecordingSession } from './recording-session.js'

const id = name => document.getElementById(name)

export function setupRecordings({ view, getRun, getState, getMedia, showDialogue, notify }) {
  const bar = id('record-bar')
  const details = id('record-details')
  const notice = id('record-notice')
  let announced, noticeTimer, presented
  let session, timer
  const startAllowed = (state = getState()) => state?.isOrganizer || getRun()?.invite.mode === 'open'
  const { finished, protect, hasAudio, clear } = setupRecordingLibrary({
    showDialogue, notify, isOwner: () => session?.status()?.role === 'owner',
  })

  function checkInputs(state = getState(), media = getMedia()) {
    const live = state?.participants.some(person =>
      (person.isSelf || person.connected) && recordingInput(person, media))
    id('record-silent').hidden = live
    id('record-dialog').setAttribute('aria-describedby', live ?
      'record-info record-privacy' : 'record-info record-silent record-privacy')
  }

  function tick() {
    session?.sync()
    const state = session?.status()
    if (state?.role === 'owner') {
      id('record-time').textContent = time(state.elapsed)
      if (details.open) id('record-detail-time').textContent = time(state.elapsed)
    }
  }

  function hideNotice() {
    clearTimeout(noticeTimer)
    if (notice.hidePopover && notice.matches(':popover-open')) notice.hidePopover()
    notice.hidden = true
  }

  function dismissWhenIdle() {
    if (notice.contains(document.activeElement)) {
      noticeTimer = setTimeout(dismissWhenIdle, 2000)
    } else hideNotice()
  }

  function announce() {
    // Keep the announcement nonmodal. Give background tabs the full interval
    // on their return. The red header button stays for the entire recording.
    clearTimeout(noticeTimer)
    if (!announced || document.hidden) return
    view.revealRecordingNotice()
    notice.hidden = false
    if (notice.showPopover && !notice.matches(':popover-open')) {
      try { notice.showPopover() }
      catch { notice.removeAttribute('popover') }
    }
    noticeTimer = setTimeout(dismissWhenIdle, 12000)
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(noticeTimer)
    else if (announced && (!notice.hidden || !presented)) {
      presented = true
      announce()
    }
  })
  id('record-dismiss').onclick = () => {
    hideNotice()
    bar.focus({ preventScroll: true })
  }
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
      if (details.open) details.close()
      id('record-status').textContent = ''
      bar.removeAttribute('title')
      bar.removeAttribute('aria-label')
      if (announced && getRun() && !getRun().exiting) notify('Audio recording stopped.')
      announced = null
      return
    }
    const starting = state.phase === 'starting'
    const paused = Boolean(state.interrupted)
    bar.dataset.phase = paused ? 'paused' : state.phase
    bar.querySelector('.record-label').textContent = t(paused ? 'Recording paused' : 'Recording')
    id('record-paused').hidden = id('record-resume').hidden = !paused
    if (state.excluded && id('record-warning').hidden) notify('Some microphones are excluded. Everyone needs an up-to-date version.')
    id('record-excluded').hidden = id('record-warning').hidden = !state.excluded
    details.setAttribute('aria-describedby', [paused && 'record-paused', 'record-description',
      state.excluded && 'record-excluded'].filter(Boolean).join(' '))
    id('record-time').hidden = state.role !== 'owner' || starting
    if (state.role === 'owner') id('record-time').textContent = time(state.elapsed)
    const label = paused ? t('Recording paused') : starting ? t('Starting recording…') :
      state.role === 'owner' ? t('Recording audio') : t('{name} is recording audio', { name: state.name })
    id('record-status').textContent = label
    id('record-detail-time').hidden = id('record-time').hidden
    id('record-details-title').textContent = label
    const hint = [label, state.excluded && t('Some microphones are excluded. Everyone needs an up-to-date version.'), t('Recording options')].filter(Boolean).join(' · ')
    bar.title = hint
    bar.setAttribute('aria-label', hint)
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
    checkInputs()
    id('recovery-option').hidden = !supportsRecovery()
    id('record-recovery').checked = false
    showDialogue('record-dialog')
  }
  id('record-start').onclick = () => {
    id('record-dialog').close()
    try {
      if (session?.begin({
        recovery: id('record-recovery').checked && supportsRecovery(),
        onRecoveryError: () => notify('Could not save the recovery copy. Recording continues in this tab.'),
      })) return
    } catch { /* A busy audio device can fail even after a successful format check. */ }
    notify('Could not record audio on this device.')
  }
  bar.onclick = () => {
    const state = session?.status()
    if (!state) return
    hideNotice()
    if (state.role === 'owner') id('record-detail-time').textContent = time(state.elapsed)
    showDialogue('record-details')
  }
  id('record-resume').onclick = () => {
    session?.resume()
    details.querySelector('[data-close]').focus()
  }
  id('record-stop').onclick = () => session?.stop()
  window.addEventListener('meeting-languagechange', render)
  return {
    bind,
    sync(state, media) {
      if (!session) return
      session.sync(state, media)
      if (id('record-dialog').open) checkInputs(state, media)
      id('record-open').hidden = !startAllowed(state) || Boolean(session.status())
    },
    hasAudio, clear,
  }
}
