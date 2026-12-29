import { supportsRecovery } from './recording-recovery.js'
import { setupRecordingLibrary, recordingTime as time } from './recording-library.js'
import { t } from './i18n.js'
import { actionIcon } from './recording-icons.js'
import { canRecord, recordingInput, recordingPressure } from './recording-audio.js'
import { createRecordingSession } from './recording-session.js'

const id = name => document.getElementById(name)

export function setupRecordings({ view, getRun, getState, getMedia, showDialogue, notify }) {
  const bar = id('record-bar')
  const details = id('record-details')
  const notice = id('record-notice')
  let announced, noticeTimer, noticeFrame, presented
  let session, timer
  let watching, pressure = '', estimateId = 0
  const startAllowed = (state = getState()) => state?.isOrganizer || getRun()?.invite.mode === 'open'
  const { finished, protect, hasAudio, clear, open } = setupRecordingLibrary({
    showDialogue, notify, isOwner: () => session?.status()?.role === 'owner',
  })

  function checkInputs(state = getState(), media = getMedia()) {
    const live = state?.participants.some(person =>
      (person.isSelf || person.connected) && recordingInput(person, media))
    id('record-silent').hidden = live
    id('record-dialog').setAttribute('aria-describedby', live ?
      'record-info record-privacy' : 'record-info record-silent record-privacy')
  }

  async function availableStorage() {
    try { return await navigator.storage?.estimate?.() }
    catch { return null }
  }

  id('record-recovery').onchange = async event => {
    const revision = ++estimateId
    const warning = id('recovery-pressure')
    warning.hidden = true
    if (!event.target.checked) return
    const estimate = await availableStorage()
    if (revision !== estimateId || !id('record-dialog').open) return
    const microphones = getState()?.participants.length || 1
    warning.hidden = !recordingPressure({ microphones, recovery: true }, 0, estimate)
  }

  function checkStorage({ storage, elapsed }) {
    if (!storage) return
    if (watching?.storage !== storage) watching = { storage, next: 0 }
    const now = performance.now()
    if (storage.recovery && !storage.failed && now >= watching.next) {
      const current = watching
      current.next = now + 60000
      void availableStorage().then(estimate => {
        if (watching === current && current.next === now + 60000) current.estimate = estimate
      })
    }
    const warning = recordingPressure(storage, elapsed, watching.estimate)
    if (pressure === warning) return
    pressure = warning
    render()
    // A failed write already triggers its own immediate notice.
    if (pressure && !storage.failed) notify(pressure, 12000)
  }

  function tick() {
    session?.sync()
    const state = session?.status()
    if (state?.role === 'owner') {
      checkStorage(state)
      id('record-time').textContent = time(state.elapsed)
      if (details.open) id('record-detail-time').textContent = time(state.elapsed)
    }
  }

  function clearNoticeTimers() {
    clearTimeout(noticeTimer)
    if (noticeFrame !== undefined) cancelAnimationFrame(noticeFrame)
    noticeFrame = undefined
  }

  function hideNotice() {
    clearNoticeTimers()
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
    clearNoticeTimers()
    if (!announced || document.hidden) return
    view.revealRecordingNotice()
    notice.hidden = false
    if (notice.showPopover && !notice.matches(':popover-open')) {
      try { notice.showPopover() }
      catch { notice.removeAttribute('popover') }
    }
    // A slow join can block the main thread after setting the text. Don't
    // count time spent waiting for the first paint as time to read it.
    noticeFrame = requestAnimationFrame(() => {
      noticeFrame = requestAnimationFrame(() => {
        noticeFrame = undefined
        if (!document.hidden && !notice.hidden) noticeTimer = setTimeout(dismissWhenIdle, 12000)
      })
    })
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearNoticeTimers()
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

  function syncControls(state, allowed) {
    const canStart = Boolean(allowed && !state)
    id('record-new').hidden = !canStart
    id('record-browse').hidden = !state || !hasAudio()
    id('record-empty-tip').hidden = Boolean(session && !allowed)
    id('record-guest-tip').hidden = !session || allowed
    const dock = id('record-open')
    dock.toggleAttribute('data-recording', Boolean(state))
    const label = id('record-dock-label')
    const title = t(state ? 'Recording' : canStart ? 'Record' : 'Recordings')
    if (label.textContent !== title) label.textContent = title
  }

  function render() {
    const state = session?.status()
    if (state && id('record-dialog').open) id('record-dialog').close()
    if (state?.role !== 'owner') {
      pressure = ''
      watching = null
    }
    protect()
    if (timer && !state) { clearInterval(timer); timer = null }
    if (state && !timer) timer = setInterval(tick, 1000)
    syncControls(state, session && startAllowed())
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
    if (state.excluded && id('record-excluded').hidden) notify('Some microphones are excluded. Everyone needs an up-to-date version.')
    id('record-warning').hidden = !state.excluded && !pressure
    id('record-excluded').hidden = !state.excluded
    id('record-pressure').hidden = !pressure
    id('record-pressure').textContent = t(pressure)
    details.setAttribute('aria-describedby', [paused && 'record-paused', 'record-description',
      state.excluded && 'record-excluded', pressure && 'record-pressure'].filter(Boolean).join(' '))
    id('record-time').hidden = state.role !== 'owner' || starting
    if (state.role === 'owner') id('record-time').textContent = time(state.elapsed)
    const label = paused ? t('Recording paused') : starting ? t('Starting recording…') :
      state.role === 'owner' ? t('Recording audio') : t('{name} is recording audio', { name: state.name })
    id('record-status').textContent = label
    id('record-detail-time').hidden = id('record-time').hidden
    id('record-details-title').textContent = label
    const hint = [label, state.excluded && t('Some microphones are excluded. Everyone needs an up-to-date version.'), t(pressure), t('Recording options')].filter(Boolean).join(' · ')
    bar.title = hint
    bar.setAttribute('aria-label', hint)
    if (starting) id('record-stop').textContent = t('Cancel')
    else actionIcon(id('record-stop'), 'stop', t('Stop recording'))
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
        if (!session) syncControls(null, false)
        if (id('record-dialog').open) id('record-dialog').close()
      },
    )
    render()
  }

  function setupRecording() {
    if (!session || session.status() || !startAllowed()) return
    if (!canRecord()) return notify('Could not record audio on this device.')
    checkInputs()
    id('recovery-option').hidden = !supportsRecovery()
    estimateId++
    id('recovery-pressure').hidden = true
    id('record-recovery').checked = false
    showDialogue('record-dialog')
  }
  id('record-open').onclick = () => {
    if (session?.status()) return bar.click()
    if (!session || !startAllowed() || hasAudio()) return open()
    setupRecording()
  }
  id('record-new').onclick = () => {
    id('recordings-dialog').close()
    setupRecording()
  }
  id('record-browse').onclick = () => {
    details.close()
    open()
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
      syncControls(session.status(), startAllowed(state))
    },
    hasAudio, clear,
  }
}
