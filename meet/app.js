import { embedded, entryUrl, readAsset } from './resources.js'
import { inviteLinks, isToken, newToken, readInvite } from './invite.js'
import { clearMeetingData, clearPrivateField, downloadDiagnostics } from './privacy-tools.js'
import { CallHealth } from './call-health.js'
import { setupInvitations } from './invitations.js'
import { clearTemporaryKeys, configured } from './ai-services.js'
import { setupRecordings } from './recordings.js'
import { setupInCall, setupParticipantMenu } from './in-call.js'
import { createSession } from './session.js'
import { connectMeeting, clearMeetingIdentity, prepareLobby, prepareVideoEncoder, relayStatus } from './transport.js'
import { MeetingMedia } from './media.js'
import { createInputPicker } from './input-picker.js'
import { backgroundLimits } from './mobile.js'
import { createTransfers } from './transfers.js'
import { setupFileOffers } from './file-offers.js'
import { createAudioCheck } from './audio-check.js'
import { renderPeerConnections, watchNetwork } from './connection-quality.js'
import { createCallLifetime } from './call-lifetime.js'
import { CallView, initials, setControlTitle } from './call-view.js'
import { initializeLocalization, locale, t } from './i18n.js'
import { createStartupTiming, renderStartupTiming } from './startup-timing.js'
import { prepareBackgroundImage, readBackgroundImage, readBackgroundPreference, rememberBackgroundImage, rememberBackgroundPreference } from './background-settings.js'
import { detectBackgroundSupport } from './longpipe-selection.js'

await initializeLocalization()

const id = name => document.getElementById(name)
const version = '0.30.0'
for (const label of document.querySelectorAll('[data-version]')) label.textContent = 'v' + version
const endedPhases = new Set(['declined', 'removed', 'ended', 'left', 'disconnected'])
const videoMetricsKey = 'ps-web-tools-meeting-video-metrics'
const autoPinScreenSharesKey = 'ps-web-tools-meeting-auto-pin-screen-shares'
const lastDisplayNameKey = 'ps-web-tools-meeting-display-name'
const keyboardShortcutsKey = 'ps-web-tools-meeting-keyboard-shortcuts'
const shortcutsEnabled = id('enable-keyboard-shortcuts')
const settingsTabs = [...id('settings-tabs').querySelectorAll('[role="tab"]')]
const backgroundPreference = readBackgroundPreference()
const backgroundRenderers = {
  'longpipe-webgl': 'WebGL 2',
  'longpipe-webgpu': 'WebGPU',
}
const backgroundErrors = {
  unavailable: 'Choose Off to use your camera without a background effect.',
  'camera-frame': 'Room to Meet could not read frames from your camera.',
  model: 'The background model could not load. Check your connection and retry.',
  image: 'The background image could not be opened. Choose another image or try Blur.',
  processing: 'The background effect stopped processing video.',
}
const toolbarShortcuts = new Map([
  ['m', ['mic-button', 'Toggle microphone']],
  ['v', ['camera-button', 'Toggle camera']],
  ['r', ['reactions-button', 'Reactions']],
  ['s', ['screen-button', 'Share or stop sharing your screen']],
  ['a', ['record-open', 'Recording options']],
  ['c', ['dock-chat', 'Chat']],
  ['p', ['dock-people', 'People']],
  ['h', ['reaction-hand', 'Raise or lower your hand']],
  ['d', ['dock-files', 'Files']],
  ['f', ['fullscreen-call', 'Toggle fullscreen']],
  ['g', ['settings-button', 'Settings']],
  ['i', ['invite-button', 'Invite people']],
  ['l', ['leave-button', 'Open the leave confirmation']],
])
const hostSettings = {
  height: ['Maximum resolution', '{value}p', [360, 540, 720, 1080, 1440]],
  frameRate: ['Maximum frame rate', '{value} fps', [10, 15, 24, 30]],
  bitrate: ['Maximum bit rate', '{value} kbps', [250, 500, 1000, 1800, 3000, 5000]],
}

let invite = null
let discardPreviewKeys = null
let entryStep = 'home'
let active = null
let links = null
let postPhase = null
let media = null
let installPrompt = null
let closing = null
let clearing = false
let spaceHeld = false
let backgroundImage = null
let selectedScene = null
let sceneRequest = null
let backgroundImageMessage = ''
let backgroundImageRevision = 0
let uploadPending = false
let backgroundImageSaves = Promise.resolve()
let backgroundSupport
let entryFeedback = { message: '', reason: '', values: {} }
const view = new CallView({
  notify,
  getAudioOutput: () => inputPicker.output,
  onPin: renderMedia,
  onGrid: updateTileDemand,
  onPersonAction: performPersonAction,
  onFileAction: performFileAction,
})
const recordings = setupRecordings({ view, getRun: () => active, getState: () => callState(active?.session),
  getMedia: () => media.getState(), showDialogue, notify })
const inCall = setupInCall({ view, getRun: () => active, showDialogue, notify, onRename: rememberName })
const participantMenu = setupParticipantMenu({
  showDialogue, getState: () => callState(active?.session), getMedia: () => media,
  mute: peerId => performPersonAction('mute', peerId),
})
const invitations = setupInvitations({
  showDialogue, notify, setFeedback, onName: rememberName, prepare: prepareVideoEncoder,
  canStart: () => !active && !closing && !clearing && !invite && entryStep === 'home',
  onStart(set, justCreated, keepPrivateUrl = false) {
    const startUrl = set.organizerUrl || set.guestUrl
    // Saved starts can recover organizer access locally. Keep the private link out of history.
    history.replaceState(null, '', keepPrivateUrl ? startUrl : set.guestUrl)
    links = set
    invite = readInvite(startUrl)
    updateEntry()
    enterMeeting({ justCreated })
  },
})
function rememberName(name) {
  id('display-name').value = name
  try { localStorage.setItem(lastDisplayNameKey, name) } catch { /* Use this name in the current tab. */ }
  invitations.identity()
}

const audioCheck = createAudioCheck({ isJoiningOrInCall: () => Boolean(active), getAudioOutput: () => inputPicker.output })
const setCallSession = createCallLifetime({ timer: id('call-time'), keepAwake: id('keep-awake') })
const inputPicker = createInputPicker({
  getMedia: () => media,
  onOutputChange: renderMedia,
  notify,
  showDialogue,
  checkBackgroundSupport,
  selectBackground,
  openSettings(kind) {
    openSettings(id(kind + '-settings-tab'))
    if (kind === 'camera') id('background-mode').focus()
  },
})

function text(element, value) {
  if (element.textContent !== value) element.textContent = value
}

function notify(message, duration = 6200) {
  const note = document.createElement('div')
  note.className = 'notice'
  note.dir = 'auto'
  note.textContent = t(message)
  const group = id('notices')
  if (group.children.length >= 4) group.firstElementChild.remove()
  group.append(note)
  setTimeout(() => note.remove(), duration)
  return note
}

function showDialogue(name) {
  const dialog = id(name)
  if (dialog.open) return
  releasePushToTalk()
  dialog.showModal()
}

function restoreDialogFocus() {
  if (document.querySelector('dialog[open]')) return
  const focused = document.activeElement
  if (focused && focused !== document.body && !focused.closest('[hidden], [inert], dialog:not([open])') &&
      !focused.disabled && focused.getClientRects().length) return
  if (!id('call').hidden) {
    const heading = id('call-title')
    const target = heading.getClientRects().length ? heading : id('dock-chat')
    target.focus()
  } else if (!id('waiting').hidden) id('waiting-heading').focus()
  else if (!id('join-form').hidden) id('join-heading').focus()
  else if (postPhase) id('post-title').focus()
  else if (!id('invite-form').hidden) id('invite-input').focus()
  else id('open-join').focus()
}

function setFeedback(message = '', reason = '', values = {}) {
  entryFeedback = { message, reason, values }
  text(id('entry-feedback'), t(message, values))
}

function freshMedia() {
  releasePushToTalk()
  const choices = media?.getState().inputDevices ?? inputPicker.initialInputs
  media?.dispose()
  media = new MeetingMedia({
    startup: () => active?.startupTiming,
    isAdmitted: peerId => active?.session?.activeCall.canShare(peerId) === true,
    displayPeers: () => active?.session?.activeCall.displayPeers(),
    getSessionId: () => active?.session?.sessionId,
    getParticipantId: peerId => active?.session?.activeCall.userIdFor(peerId),
  })
  // Keep this tab's choices through a rejoin. Restoring IDs never starts capture.
  for (const [kind, choice] of Object.entries(choices ?? {})) {
    if (choice) void media.setInputDevice(kind, choice)
  }
  media.addEventListener('notice', event => {
    // The preview and device settings announce capture failures inline.
    if (event.target !== media) return
    const preview = !id('entry').hidden && !id('join-form').hidden
    const settings = id('settings-dialog').open
    if (preview || settings) {
      const { cameraError, microphoneError } = media.getState()
      if (cameraError && t(cameraError) === event.detail && (preview || !id('camera-settings').hidden)) return
      if (microphoneError && t(microphoneError) === event.detail && (preview || !id('audio-settings').hidden)) return
    }
    notify(event.detail)
  })
  media.addEventListener('change', renderMedia)
  media.addEventListener('handraised', event => {
    if (event.target !== media || !active || active.exiting) return
    const person = callState(active.session)?.participants?.find(person => person.connected && person.peerId === event.detail)
    if (person) notify(t('{name} raised a hand.', { name: person.name }), 4000).dataset.raised = person.peerId
  })
  media.setVideoMetrics(metrics.checked)
  media.setHardwareEncoding(id('hardware-encoding').checked)
  media.setDataSaver(id('data-saver').checked)
  media.addEventListener('speakingchange', event => {
    if (event.target === media && active && !active.exiting) view.renderSpeaking(event.detail)
  })
  media.addEventListener('statschange', event => {
    if (event.target !== media || !active || active.exiting) return
    const connectionsVisible = view.panel === 'people' && id('people-connections').open
    const data = metrics.checked ? media.getState() : { connections: media.connectionSnapshot() }
    const playback = view.checkPlayback(data.connections)
    active.health.observe(data.connections, playback, media.effectProgress)
    if (metrics.checked) view.renderMetrics(data)
    if (connectionsVisible || active.failures.size) renderConnections(data)
  })
  applyBackground()
  renderMedia()
}

function showCall(visible) {
  if (!visible && id('participant-menu').open) id('participant-menu').close()
  if (!visible && id('remove-dialog').open) id('remove-dialog').close()
  setCallSession(visible ? active.sessionId : null)
  id('entry').hidden = visible
  id('entry-footer').hidden = visible
  id('call').hidden = !visible
  id('entry-settings').hidden = visible
  id('brand-name').hidden = visible
  id('call-info').hidden = !visible
  id('call-actions').hidden = !visible
  document.body.classList.toggle('is-in-call', visible)
}

function updateEntry() {
  showCall(false)
  const home = !invite && entryStep === 'home'
  id('entry').dataset.step = postPhase ? 'post' : invite ? 'preview' : entryStep
  id('entry-actions').hidden = !home
  invitations.identity()
  id('post-call').hidden = !postPhase
  if (postPhase) {
    const ended = postPhase === 'ended'
    const restart = ended && (invite.isOrganizer || invite.mode === 'open')
    text(id('post-title'), t(ended ? 'Meeting ended' : 'You left the meeting'))
    const rejoin = id('rejoin')
    const back = id('post-home')
    text(rejoin, t(!ended ? 'Rejoin' : restart ? 'Restart this meeting' : 'Use invite again'))
    rejoin.className = ended ? 'button button-secondary' : 'button button-primary'
    back.className = ended ? 'button button-primary' : 'button button-quiet'
    // Keep keyboard and visual order together, below any unsaved recording.
    if (ended) rejoin.before(back)
    else id('another-meeting').after(back)
  }
  id('invite-form').hidden = !!invite || entryStep !== 'invite'
  id('join-form').hidden = !invite || Boolean(postPhase)
  id('waiting').hidden = true
  disableStart(Boolean(closing))
  id('manage-invite').hidden = !invite?.isOrganizer
  text(id('entry-title'), postPhase ? callTitle(invite) : invite ? displayMeetingTitle(invite.title) : t('Free private video calls.'))
  text(id('entry-description'), !invite || postPhase
    ? t('No ads, subscriptions, or apps to install.')
    : invite.isOrganizer ? t('This private link lets you open and manage the call. Participants connect directly through their browsers.')
      : t('You can join with your mic and camera off. Browsers connect directly using encryption.'))
  text(id('join-heading'), t(invite?.isOrganizer ? 'Start as organizer' : 'Ready to join?'))
  text(id('join-button'), t(invite?.isOrganizer ? 'Start meeting' : 'Join meeting'))
  id('display-name').placeholder = t(invite?.isOrganizer ? 'Organizer' : 'Guest')
  updatePageTitle(invite)
  renderMedia()
}

function disableStart(disabled) {
  for (const button of ['open-create', 'saved-button', 'saved-start', 'join-button', 'rejoin', 'another-meeting']) {
    id(button).disabled = disabled
  }
}

function callTitle(room) {
  return room.title === 'Meeting' ? id('brand-name').textContent : room.title
}

function updatePageTitle(room) {
  document.title = room && room.title !== 'Meeting'
    ? t('{title} · Room to Meet', { title: room.title })
    : id('brand-name').textContent
}

function displayMeetingTitle(title) {
  return title === 'Meeting' ? t('Meeting') : title
}

function clearInvitePaste() {
  const input = clearPrivateField(id('invite-input'))
  input.removeAttribute('aria-invalid')
}

function openEntryStep(step, focusId) {
  if (entryStep === 'invite') clearInvitePaste()
  entryStep = step
  setFeedback()
  updateEntry()
  id(focusId).focus()
}

function loadLocation() {
  clearInvitePaste()
  discardPreviewKeys?.()
  discardPreviewKeys = null
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close()
  links = null
  postPhase = null
  invitations.reset()
  invite = null
  entryStep = 'home'
  setFeedback()
  try {
    invite = readInvite()
    if (invite) links = inviteLinks(invite, entryUrl(location.href))
    else if (location.hash) setFeedback('This invite could not be read. Check the full link in the invitation.')
  } catch (error) {
    setFeedback(error.message)
  }
  try {
    const field = id('display-name')
    field.value = (localStorage.getItem(lastDisplayNameKey) ?? '').slice(0, field.maxLength)
  } catch { /* Joining and creating also work without storage. */ }
  updateEntry()
  if (invite && globalThis.crypto?.subtle) discardPreviewKeys = prepareLobby(invite)
  void offerSavedStart()
}

function showSavedStart(available) {
  id('saved-start').hidden = !available
  id('join-button').classList.toggle('button-secondary', available)
  id('join-button').classList.toggle('button-primary', !available)
}

// An organizer following their own calendar event can choose to host. Never
// turn a visit to a guest URL into an automatic use of an organizer key.
async function offerSavedStart() {
  const current = links
  showSavedStart(false)
  if (invite?.mode !== 'controlled' || invite.isOrganizer) return
  const match = await invitations.organizerFor(current.guestUrl)
  if (current === links && !active && match) showSavedStart(true)
}

id('saved-start').addEventListener('click', async () => {
  if (!links || active || closing || clearing) return
  const current = links
  const match = await invitations.organizerFor(current.guestUrl)
  if (current !== links || active || closing || clearing) return
  showSavedStart(false)
  if (!match) {
    id('join-button').focus()
    return
  }
  links = match
  invite = readInvite(links.organizerUrl)
  updateEntry()
  enterMeeting()
})

function meetingName(typed = id('display-name').value.trim()) {
  return typed || t(invite?.isOrganizer ? 'Organizer' : 'Guest')
}

function waiting(title, description = '', spinning = true) {
  const first = id('waiting').hidden
  id('entry-actions').hidden = true
  id('post-call').hidden = true
  id('invite-form').hidden = true
  id('join-form').hidden = true
  id('preview-video').srcObject = null
  id('waiting').hidden = false
  audioCheck.render()
  id('waiting-indicator').hidden = !spinning
  text(id('waiting-heading'), t(title))
  text(id('waiting-description'), t(description))
  text(id('exit-waiting'), t(active ? 'Cancel joining' : 'Go back'))
  if (first && !document.querySelector('dialog[open]')) id('waiting-heading').focus()
}

function formatWait(state) {
  if (state.waitingReason === 'organizer') return ['Waiting for the organizer', 'The meeting opens when the organizer starts it from their private link.']
  if (state.waitingReason === 'locked') return ['Entry is locked', 'You can join when the organizer opens entry.']
  return ['Waiting for approval', 'Someone in the meeting will be able to admit you.']
}

function reportRoomError(run, error) {
  if (active !== run) return
  if (error.code === 'relay-failed') {
    run.health.mark('discovery')
    run.discoveryFailed = true
    if (id('call').hidden) setFeedback('Room discovery is temporarily unavailable. The app will keep retrying.', 'discovery')
    else notify('Room discovery is temporarily unavailable.')
  } else if (error.code === 'peer-connect-failed') {
    run.health.mark('connection')
    const person = callState(run.session)?.participants.find(item => item.peerId === error.peerId || item.lobbyPeerId === error.peerId)
    const peer = person?.name || error.peerId?.slice(0, 7) || t('A participant')
    const message = 'A direct connection to {peer} could not be established.'
    run.failures.set(error.peerId, { message, values: { peer } })
    if (id('call').hidden) setFeedback(message, 'peer-connection', { peer })
    else notify(t(message, { peer }))
  } else if (error.code === 'handshake-failed') {
    run.health.mark('verification')
    run.failures.set(error.peerId, { message: 'A connection was blocked because peer verification failed.' })
    if (id('call').hidden) setFeedback('A connection was blocked because peer verification failed.')
  }
  if (run.failures.size > 12) run.failures.delete(run.failures.keys().next().value)
  renderConnections()
}

function releaseRun(run) {
  run.health.clear()
  setCallSession(null)
  discardPreviewKeys?.()
  discardPreviewKeys = null
  closeCallTransport(run)
  run.startupTiming.stop()
  run.unsubscribers.forEach(unsubscribe => unsubscribe())
  clearInterval(run.statusTimer)
  resetConnectionsPanel()
  view.reset()
  freshMedia()
}

function finishRun(run, phase) {
  if (active !== run) return
  active = null
  if (run.session?.closed) {
    const completion = run.session.closed
    closing = completion
    void completion.then(() => {
      run.releaseIdentity?.()
      if (closing === completion) {
        closing = null
        if (!active) disableStart(false)
      }
    })
  } else {
    run.releaseIdentity?.()
  }
  if (phase === 'ended' || phase === 'removed' || phase === 'declined' || (phase === 'left' && run.explicitLeave)) {
    clearMeetingIdentity(run.invite.roomId)
  }
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close()
  releaseRun(run)
  postPhase = run.admitted && (phase === 'ended' || (phase === 'left' && run.explicitLeave)) ? phase : null
  updateEntry()
  const messages = {
    ended: 'The organizer ended this call. The invite can be used for the next meeting.',
    removed: 'You were removed from the meeting.',
    declined: 'Your request to join was declined.',
  }
  setFeedback(messages[phase])
  id(postPhase ? 'post-title' : invite ? 'join-heading' : 'open-join').focus()
}

function goBack({ disconnect = false } = {}) {
  releasePushToTalk()
  const run = active
  if (!run) {
    media.releaseCapture()
    return Promise.resolve()
  }
  if (run.exit) return run.exit

  run.exiting = true
  setCallSession(null)
  run.explicitLeave = !disconnect
  run.connectionSetup.abort()
  media.releaseCapture()
  closeCallTransport(run)
  run.exit = (async () => {
    try {
      await run.setup
      if (run.session) {
        if (disconnect) await run.session.disconnect()
        else await run.session.leave()
      } else {
        await run.room?.leave()
      }
    } catch {
      // Local tracks are already stopped, even if signaling cannot finish leaving.
    } finally {
      finishRun(run, 'left')
    }
  })()
  return run.exit
}

function startTransfers(run, room) {
  return createTransfers({
    room,
    isAllowed: peerId => active === run && !run.exiting && run.session?.activeCall.room === room &&
      run.session.activeCall.canShare(peerId),
    getSessionId: () => run.session?.sessionId,
    audioHealth: peerId => media.shouldPauseTransfer(peerId),
    onChange: rows => { if (active === run && run.callRoom === room) view.renderFiles(rows) },
  })
}

function closeCallTransport(run) {
  fileOffers.reset(run)
  run.transfers?.dispose()
  if (run.transfers) view.renderFiles([])
  run.transfers = null
  run.chat = null
  run.callRoom = null
  run.callUnsubscribers.splice(0).forEach(unsubscribe => unsubscribe())
}

function syncCallTransport(run, room) {
  if (run.callRoom === room) return
  closeCallTransport(run)
  run.callRoom = room
  if (room) {
    const chat = room.makeAction('meeting-chat-v1')
    run.chat = chat
    inCall.bind(run, room)
    recordings.bind(run, room)
    run.callUnsubscribers.push(
      room.onError(error => reportRoomError(run, error)),
      chat.onReceive(({ peerId, byteLength }) => byteLength <= 10_000 &&
        active === run && !run.exiting && run.session.activeCall.room === room && run.session.activeCall.canShare(peerId)),
      chat.onMessage((message, context) => receiveChat(run, room, message, context)),
    )
    run.transfers = startTransfers(run, room)
  }
  media.setRoom(room)
}

function callState(session, state = session?.state) {
  if (state?.phase !== 'active') return state
  const call = session.activeCall
  const byUser = state.participants.length > 2 ? new Map() : null
  if (byUser) {
    for (const [id, user] of call.displayPeers()) if (!byUser.has(user)) byUser.set(user, id)
  }
  return {
    ...state,
    selfPeerId: call.selfPeerId ?? state.selfPeerId,
    participants: state.participants.map(person => {
      const peerId = person.isSelf ? call.selfPeerId :
        byUser ? byUser.get(person.userId) : call.peerIdFor(person.userId)
      return { ...person, peerId: peerId ?? person.peerId, lobbyPeerId: person.peerId, connected: person.isSelf || Boolean(peerId) }
    }),
  }
}

function connectedFileRecipients(state, allowed) {
  return state.participants.filter(person => !person.isSelf && person.connected !== false && allowed.has(person.peerId))
}

function noticeFromSession(event) {
  if (event.type === 'joined' || event.type === 'rejoined') notify(t(event.type === 'joined' ? '{name} joined.' : '{name} rejoined.', { name: event.name || t('Someone') }), 3200)
  if (event.type === 'left' && event.name) notify(t('{name} left.', { name: event.name }), 3200)
  if (event.type === 'muted') notify(t('{name} muted your microphone.', { name: event.name || t('A participant') }))
}

function onSessionChange(run, state) {
  if (active !== run || !run.session) return
  if (endedPhases.has(state.phase)) { finishRun(run, state.phase); return }
  if (run.exiting) return

  run.syncRecovery?.(state.participants)
  const call = run.session.activeCall
  const allowed = new Set(call.targets())
  for (const peerId of run.allowed) {
    if (!allowed.has(peerId)) run.transfers?.peerLeft(peerId)
  }
  run.allowed = allowed
  if (state.phase !== 'active') {
    syncCallTransport(run, null)
    const wasInCall = !id('call').hidden
    showCall(false)
    if (wasInCall) {
      run.sessionId = null
      run.recentMessages.clear()
      view.reset()
      freshMedia()
    } else {
      media.syncPeers()
    }
    if (state.phase === 'waiting') waiting(...formatWait(state))
    else waiting('Connecting to the meeting', 'Finding the people who opened this link.')
    return
  }

  const first = id('call').hidden
  if (run.sessionId && run.sessionId !== state.sessionId) {
    media.setHandRaised(false)
    releasePushToTalk()
    run.recentMessages.clear()
    view.reset()
  }
  run.sessionId = state.sessionId
  run.admitted = true
  run.startupTiming.mark('admitted')
  syncCallTransport(run, call.room)
  showCall(true)
  text(id('call-title'), callTitle(run.invite))
  id('call-title').title = callTitle(run.invite)
  id('organizer-links').hidden = !links?.organizerUrl
  id('organizer-controls').hidden = !state.isOrganizer
  id('live-admission').value = state.admission
  id('lock-entry').checked = state.locked
  if (state.selfMuted && !run.wasMuted) media.applyRoomMute()
  run.wasMuted = state.selfMuted
  view.setFileRecipients(connectedFileRecipients(callState(run.session, state), allowed))
  media.syncPeers()
  renderMedia()
  if (first && !document.querySelector('dialog[open]')) id('call-title').focus()
}

function enterMeeting({ justCreated = false } = {}) {
  if (active || closing || clearing || !invite) return
  if (!globalThis.crypto?.subtle) {
    setFeedback('Open Room to Meet in a recent browser over HTTPS or on localhost.')
    return
  }
  if (typeof RTCPeerConnection !== 'function') {
    setFeedback('This browser cannot start a WebRTC call. Open the invite in another browser.')
    return
  }
  postPhase = null
  setFeedback()
  const run = {
    invite, allowed: new Set(), failures: new Map(), recentMessages: new Set(), unsubscribers: [],
    callRoom: null, callUnsubscribers: [], startupTiming: createStartupTiming(), health: new CallHealth(),
    connectionSetup: new AbortController(), discoveryFailed: false, wasMuted: false,
  }
  const typedName = id('display-name').value.trim()
  const name = meetingName(typedName)
  rememberName(typedName)
  active = run
  if (media.getState().cameraOn) run.startupTiming.mark('cameraCaptured', 0)
  run.unsubscribers.push(watchNetwork(id('network-notice')))
  waiting('Connecting to the meeting', 'Finding the people who opened this link.')
  run.setup = connectRun(run, name, justCreated)
}

async function connectRun(run, name, justCreated) {
  try {
    const { room, releaseIdentity, organizerKeys, joinCall, syncRecovery, rediscover } = await connectMeeting(run.invite, {
      signal: run.connectionSetup.signal, timing: run.startupTiming,
    })
    run.room = room
    run.syncRecovery = syncRecovery
    run.releaseIdentity = releaseIdentity
    if (run.exiting) return
    run.unsubscribers.push(room.onError(error => reportRoomError(run, error)))
    const session = await createSession(room, run.invite, {
      name, organizerKeys, joinCall, rediscover,
      // Only Meet now owns a brand-new invite. Saved links must first look for a live call.
      startupDelay: justCreated ? 0 : undefined,
      onChange: state => onSessionChange(run, state),
      onNotice: event => { if (active === run) noticeFromSession(event) },
    })
    run.session = session
    if (run.exiting) return
    run.statusTimer = setInterval(() => {
      if (run.discoveryFailed || run.failures.size || (view.panel === 'people' && id('people-connections').open)) {
        renderConnections()
      }
    }, 1800)
    onSessionChange(run, session.state)
    renderConnections()
  } catch {
    if (active !== run || run.exiting) return
    media.releaseCapture()
    if (run.session) await run.session.disconnect().catch(() => {})
    else await run.room?.leave().catch(() => {})
    finishRun(run, 'left')
    if (!active && invite === run.invite) {
      setFeedback('The meeting could not start. Check the link and your internet connection, then try again.')
    }
  }
}

function receiveChat(run, room, message, { peerId }) {
  const call = run.session?.activeCall
  if (active !== run || run.exiting || call?.room !== room || !call.canShare(peerId) || !message || message.sessionId !== run.session.sessionId ||
    !isToken(message.id, 16) || typeof message.text !== 'string' ||
    message.text.length > 2000 || !message.text.trim()) return
  const messageKey = `${peerId}/${message.id}`
  if (run.recentMessages.has(messageKey)) return
  const userId = call.userIdFor(peerId)
  const person = run.session.state.participants.find(record => record.userId === userId)
  if (!person) return
  run.recentMessages.add(messageKey)
  if (run.recentMessages.size > 600) run.recentMessages.delete(run.recentMessages.values().next().value)
  view.addChat(person.name, message.text)
}

async function sendChat(event) {
  event.preventDefault()
  const run = active
  const state = run?.session?.state
  const input = id('chat-input')
  const message = input.value
  const targets = run?.session?.activeCall.targets() || []
  if (state?.phase !== 'active' || run.exiting || !message.trim()) return
  if (!run.chat || !targets.length) { notify('Wait for another participant to connect before sending a message.'); return }
  input.value = ''
  view.addChat(state.participants.find(person => person.isSelf)?.name || t('You'), message, true)
  try {
    await run.chat.send({ sessionId: state.sessionId, id: newToken(), text: message }, { target: targets })
  } catch {
    if (active === run) notify('A connection changed while sending. The message may have missed someone.')
  }
}

let panelLauncher = null
function choosePanel(name, launcher) {
  if (active?.session?.state.phase !== 'active') return
  if (launcher) panelLauncher = launcher
  if (launcher && view.panel === name) return closePanel()
  view.setPanel(name, { enter: !!launcher })
  if (view.panel === 'people') renderConnections()
  if (window.matchMedia('(max-width: 850px)').matches) {
    id('side-panel').scrollIntoView({ block: 'nearest' })
  }
}

function closePanel() {
  const panel = view.panel
  view.setPanel(null)
  if (panel) (panelLauncher?.getClientRects().length ? panelLauncher : id('dock-' + panel)).focus()
  panelLauncher = null
}

// Bind confirmation to this exact participant and session. A stale dialog
// must never apply to a replacement connection, even with an identical name.
function confirmRemoval(session, peerId, userId, person) {
  const dialog = id('remove-dialog')
  text(id('remove-person'), person.name)
  id('confirm-remove').onclick = async () => {
    dialog.close()
    if (active?.session !== session || active.exiting ||
        session.activeCall.userIdFor(peerId) !== userId) return
    const current = session.state.participants.find(entry => entry.userId === userId)
    try {
      if (current?.peerId === person.peerId && current.name === person.name &&
          await session.remove(current.peerId)) return
      notify('This participant or room setting has changed.')
    } catch {
      notify('The room action could not be completed.')
    }
  }
  showDialogue('remove-dialog')
}

id('remove-dialog').addEventListener('close', event => {
  if (event.target.open) return
  id('confirm-remove').onclick = null
  text(id('remove-person'), '')
})

async function performPersonAction(action, peerId) {
  const session = active?.session
  if (!session) return
  try {
    const userId = action === 'admit' || action === 'decline' ? null : session.activeCall.userIdFor(peerId)
    const person = userId && session.state.participants.find(person => person.userId === userId)
    if (action === 'remove') {
      if (person && session.state.isOrganizer) confirmRemoval(session, peerId, userId, person)
      else notify('This participant or room setting has changed.')
      return
    }
    if (!await session[action]?.(person?.peerId || peerId)) notify('This participant or room setting has changed.')
  } catch {
    notify('The room action could not be completed.')
  }
}

function performFileAction(action, id) {
  const transfers = active?.transfers
  if (transfers) void Promise.resolve(transfers[action]?.(id)).catch(() => notify('The file action could not be completed.'))
}

function setPressed(button, enabled, iconName) {
  button.setAttribute('aria-pressed', String(enabled))
  if (iconName) button.firstElementChild.className = `icon icon-${iconName}`
}

function setCaptureBusy(button, cancel, available = true) {
  button.disabled = !available || Boolean(active?.exiting)
  // Permission may remain unanswered indefinitely. A second press always
  // cancels our pending intent, even if the browser keeps its prompt open.
  if (cancel) {
    button.dataset.capturePending = ''
    button.setAttribute('aria-label', cancel)
    button.firstElementChild.className = 'icon icon-close'
  } else if (button.hasAttribute('data-capture-pending')) {
    delete button.dataset.capturePending
    if (button.id === 'preview-mic') button.setAttribute('aria-label', t('Microphone'))
    else if (button.id === 'preview-camera') button.setAttribute('aria-label', t('Camera'))
    else button.removeAttribute('aria-label')
  }
}

function releasePushToTalk() {
  if (spaceHeld) media.stopPushToTalk()
}

function isSpace(event) {
  return event.code === 'Space' || event.key === ' '
}

function handleShortcut(event) {
  if (!shortcutsEnabled.checked || event.repeat || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || document.hidden) return
  const target = event.target
  if (target instanceof Element && target.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return

  if (event.key === '?') {
    if (document.querySelector('dialog[open]:not(#shortcuts-dialog):not(#settings-dialog)')) return
    event.preventDefault()
    if (id('shortcuts-dialog').open) id('shortcuts-dialog').close()
    else showDialogue('shortcuts-dialog')
    return
  }

  const state = active?.session?.state
  if (!event.shiftKey || state?.phase !== 'active' || active.exiting || document.querySelector('dialog[open]')) return
  const shortcut = toolbarShortcuts.get(event.key.toLowerCase())
  if (!shortcut) return
  const button = id(shortcut[0])
  if (button.disabled || button.getAttribute('aria-disabled') === 'true' ||
      (view.fullscreenTile && button.id !== 'fullscreen-call')) return
  event.preventDefault()
  button.click()
}

function updateShortcutHints() {
  for (const [key, [buttonId, label]] of toolbarShortcuts) {
    const button = id(buttonId)
    const shiftKey = `Shift+${key.toUpperCase()}`
    if (shortcutsEnabled.checked) button.setAttribute('aria-keyshortcuts', shiftKey)
    else button.removeAttribute('aria-keyshortcuts')
    const title = buttonId === 'fullscreen-call'
      ? (button.getAttribute('aria-pressed') === 'true' ? 'Exit fullscreen' : 'Fullscreen meeting') : label
    setControlTitle(button, t(title))
  }
}

window.addEventListener('keydown', event => {
  if (event.defaultPrevented) return
  if (!isSpace(event)) {
    handleShortcut(event)
    return
  }
  if (spaceHeld && event.repeat) {
    event.preventDefault()
    return
  }
  // A fresh press can follow a blur that hid the previous keyup.
  if (spaceHeld) {
    releasePushToTalk()
    spaceHeld = false
  }
  if (!shortcutsEnabled.checked || event.repeat || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const state = active?.session?.state
  if (state?.phase !== 'active' || active.exiting || document.hidden || document.querySelector('dialog[open]')) return
  const target = event.target
  if (target instanceof Element &&
      target.closest('input, textarea, select, [contenteditable], [role="textbox"], button, summary, a[href], .side-panel')) return
  event.preventDefault()
  spaceHeld = true
  if (state.selfMuted) {
    notify('Use the Mic button to unmute after a room mute.')
    return
  }
  void media.startPushToTalk()
})
window.addEventListener('keyup', event => {
  if (!spaceHeld || !isSpace(event)) return
  event.preventDefault()
  releasePushToTalk()
  spaceHeld = false
}, true)
window.addEventListener('blur', releasePushToTalk)

function renderMedia() {
  if (!media) return
  const data = media.getState()
  active?.health.interruptions(data.interrupted)
  const microphone = Boolean(data.local.audio)
  const camera = data.cameraOn
  if (camera || data.pending.has('camera')) restoreScene()
  const sharing = Boolean(data.local.screen)
  const cameraInterrupted = Boolean(data.interrupted?.has('camera'))
  const startingBackground = data.background.status === 'loading'
  const failedBackground = data.background.status === 'error'
  const cancelMic = !microphone && data.pending.has('audio') && t('Cancel microphone request')
  const cancelCamera = !camera && data.pending.has('camera') && t('Cancel camera request')
  const cancelScreen = data.pending.has('screen') && t('Cancel screen sharing request')

  for (const button of [id('preview-mic'), id('mic-button')]) {
    setPressed(button, microphone, microphone ? 'mic' : 'mic-off')
    setCaptureBusy(button, cancelMic)
  }
  const micButton = id('mic-button')
  id('preview-mic').title = cancelMic || t(microphone ? 'Turn off microphone' : 'Turn on microphone')
  if (data.pushToTalkActive) micButton.title = t('Release Space to mute.')
  else if (cancelMic) setControlTitle(micButton, cancelMic)
  else setControlTitle(micButton, t('Toggle mic'), shortcutsEnabled.checked ? t('Hold Space to talk.') : '')
  for (const button of [id('preview-camera'), id('camera-button')]) {
    setPressed(button, camera, camera ? 'camera' : 'camera-off')
    setCaptureBusy(button, cancelCamera)
  }
  const cameraTitle = cancelCamera || t(camera ? 'Turn off camera' : 'Turn on camera')
  setControlTitle(id('camera-button'), cameraTitle)
  id('preview-camera').title = cameraTitle
  text(id('preview-avatar'), initials(meetingName()))
  const preview = id('preview-video')
  const previewStream = id('entry').hidden || id('join-form').hidden ? null : data.local.camera
  if (preview.srcObject !== previewStream) preview.srcObject = previewStream
  preview.hidden = !previewStream
  id('preview-avatar').hidden = Boolean(previewStream)
  const previewStatus = failedBackground ? 'Camera processing failed. Camera off.' :
    startingBackground ? 'Starting camera effects…' : cameraInterrupted ? 'Camera temporarily paused' : ''
  text(id('preview-camera-status'), t(data.cameraError ?? previewStatus))
  text(id('preview-mic-status'), t(data.microphoneError))
  setPressed(id('screen-button'), sharing, 'screen')
  id('sharing-bar').hidden = !sharing
  setPressed(id('reaction-hand'), data.handRaised)
  id('dock-hand').hidden = !data.handRaised
  text(id('reaction-hand-label'), t(data.handRaised ? 'Lower hand' : 'Raise hand'))
  setCaptureBusy(id('screen-button'), cancelScreen, data.screenAvailable)
  id('screen-note').hidden = data.screenAvailable
  if (data.screenAvailable) setControlTitle(id('screen-button'), cancelScreen || t(sharing ? 'Stop sharing screen' : 'Share screen'))
  else id('screen-button').title = t('Screen capture is unavailable in this browser.')
  text(id('screen-note'), t('Screen capture is unavailable in this browser.'))
  id('receive-camera').checked = data.receiving.camera
  id('receive-screen').checked = data.receiving.screen
  id('music-mode').checked = data.music
  for (const input of document.querySelectorAll('[data-processing]')) input.checked = !!data.processing[input.dataset.processing]
  const actual = [['echoCancellation', 'Echo cancellation'], ['noiseSuppression', 'Noise suppression'], ['autoGainControl', 'Automatic gain']]
    .filter(([key]) => typeof data.actualProcessing[key] === 'boolean')
    .map(([key, label]) => t(data.actualProcessing[key] ? '{setting} on' : '{setting} off', { setting: t(label) }))
  text(id('audio-settings-actual'), actual.length ? t('The browser is using {settings}.', { settings: new Intl.ListFormat(locale()).format(actual) }) : '')
  renderBackground(data.background, data.cameraError, data.quality.camera.height)
  inputPicker.render(data)
  audioCheck.render(data)

  const state = callState(active?.session)
  if (state?.phase !== 'active') return
  for (const note of id('notices').querySelectorAll('[data-raised]')) {
    if (!data.remote.get(note.dataset.raised)?.handRaised) note.remove()
  }
  recordings.sync(state, data)
  if (state.participants.length > 1) active.dismissed = true
  id('first-invite').hidden = Boolean(active.dismissed || sharing || state.locked || !links ||
    (!state.isOrganizer && active.invite.mode !== 'open'))
  text(id('first-policy'), t(state.admission === 'automatic' ? 'Guests join automatically.' : 'Guests need approval.'))
  view.renderTiles(state, data)
  view.renderPeople(state)
  participantMenu.update(state, data)
  view.renderNetwork(data.connections, notify)
  updateTileDemand(state)
  renderConnections(data, state)
}

function updateTileDemand(state = callState(active?.session)) {
  if (state?.phase !== 'active') return
  const focusedTile = view.fullscreenTile || view.focused
  const gallery = !focusedTile && view.gridDemand !== view.gridProfile ? view.gridDemand : null
  const base = focusedTile ? 'thumbnail' : view.gridProfile
  media.setPreviewDemand(focusedTile === `${state.selfPeerId}/camera` ? 'normal' : focusedTile ? 'thumbnail' : view.gridDemand)
  for (const peerId of active.session.activeCall.targets()) {
    const camera = focusedTile === `${peerId}/camera` ? 'pinned' : base
    const screen = focusedTile === `${peerId}/screen` ? 'pinned' : base
    media.setTileQuality(peerId, camera, screen, gallery)
  }
}

function setConnectionWarning(visible) {
  const warning = id('people-connection-warning')
  warning.hidden = !visible
  id('people-connection-dot').dataset.state = visible ? 'warning' : 'good'
  for (const control of [id('dock-people'), id('header-people'), document.querySelector('[data-panel="people"]')]) {
    control.toggleAttribute('data-connection-warning', visible)
    control.setAttribute('aria-describedby', visible ? `waiting-announcement ${warning.id}` : 'waiting-announcement')
  }
}

function resetConnectionsPanel() {
  id('people-connections').open = false
  id('health-tip').hidden = true
  text(id('health-tip'), '')
  setConnectionWarning(false)
  text(id('relay-status'), '')
  renderStartupTiming(id('startup-timing'), null, t, locale())
  text(id('connection-feedback'), '')
  id('connection-feedback').hidden = true
  const list = id('connections-list')
  list.replaceChildren()
  delete list.dataset.snapshot
}

function renderConnections(data, sessionState) {
  const run = active
  if (!run?.room) return
  const { ready, total } = relayStatus()
  if (ready && run.discoveryFailed) {
    run.discoveryFailed = false
    if (id('call').hidden && entryFeedback.reason === 'discovery') setFeedback()
  }
  const state = sessionState ?? callState(run.session)
  const connections = data?.connections ?? media.connectionSnapshot()
  const targets = run.allowed.size
  for (const peerId of run.failures.keys()) {
    if (run.allowed.has(peerId) && connections.get(peerId)?.state === 'connected') run.failures.delete(peerId)
  }
  const callError = run.session?.activeCall.error
  setConnectionWarning(Boolean(run.discoveryFailed || callError || run.failures.size || view.reconnecting))
  const feedback = id('connection-feedback')
  feedback.hidden = !run.discoveryFailed && !callError
  text(feedback, callError ? t(callError) :
    run.discoveryFailed ? t('The discovery relays are temporarily unavailable. The app will keep retrying.') : '')
  if (state?.phase === 'active') {
    const count = state.participants.length
    const countLabel = count === 1 ? t('Only you') : t({ one: '{count} person', other: '{count} people' }, { count })
    text(id('header-count'), t('{count}', { count }))
    id('header-people').setAttribute('aria-label', t('People') + ', ' + countLabel)
    const connectionLabel = targets ? t({ one: '{count} direct connection', other: '{count} direct connections' }, { count: targets })
      : t(callError || (run.discoveryFailed ? 'Discovery unavailable' : 'Ready for others'))
    const roomMute = state.selfMuted ? t('{name} muted you', { name: state.selfMutedBy || t('A participant') }) : ''
    text(id('call-status'), [countLabel, connectionLabel, roomMute].filter(Boolean).join(' · '))
  }
  if (view.panel !== 'people' || !id('people-connections').open) return
  const hint = run.health.hint
  const help = id('health-tip')
  help.hidden = !hint
  text(help, hint === 'network' ? t('The connection is struggling. Try Data saver in Display settings or turn off video.')
    : hint === 'camera' ? t('Your camera is active, but video has stopped encoding. Try turning the camera off and on.') : '')
  renderStartupTiming(id('startup-timing'), run.startupTiming, t, locale())
  text(id('relay-status'), ready ? t('{ready} of {total} discovery relays connected.', { ready, total }) : t('Searching for a public discovery relay.'))
  renderPeerConnections(id('connections-list'), state, connections, run.failures)
}

function mountQualityFields() {
  for (const group of document.querySelectorAll('[data-quality]')) {
    const kind = group.dataset.quality
    for (const [key, [name, unit, values]] of Object.entries(hostSettings)) {
      let select = group.querySelector(`[data-quality-key="${key}"]`)
      if (!select) {
        const label = document.createElement('label')
        label.className = 'field'
        label.append(document.createElement('span'))
        select = document.createElement('select')
        select.dataset.qualityKey = key
        select.append(new Option('', ''), ...values.map(value => new Option('', String(value))))
        select.addEventListener('change', () => {
          const options = Object.fromEntries([...group.querySelectorAll('select')].map(field => [field.dataset.qualityKey, field.value ? Number(field.value) : null]))
          void media.setQuality(kind, options)
        })
        label.append(select)
        group.append(label)
      }
      select.parentElement.firstChild.textContent = t(name)
      select.setAttribute('aria-label', t('{kind} {setting}', { kind: t(kind === 'camera' ? 'Camera' : 'Screen share'), setting: t(name) }))
      select.options[0].textContent = t('Auto')
      values.forEach((value, index) => { select.options[index + 1].textContent = t(unit, { value }) })
    }
  }
}

function selectSettingsTab(selected) {
  if (selected === id('camera-settings-tab')) {
    void checkBackgroundSupport()
    restoreScene()
  }
  for (const tab of settingsTabs) {
    const activeTab = tab === selected
    tab.setAttribute('aria-selected', String(activeTab))
    tab.tabIndex = activeTab ? 0 : -1
    id(tab.getAttribute('aria-controls')).hidden = !activeTab
  }
  id('settings-body').scrollTop = 0
  inputPicker.show(selected === id('camera-settings-tab') ? 'camera' : selected === id('audio-settings-tab') ? 'audio' : null)
  audioCheck.render()
  selected.focus()
}

function openSettings(selected = settingsTabs[0]) {
  const data = media.getState()
  for (const field of document.querySelectorAll('[data-quality-key]')) {
    const kind = field.closest('[data-quality]').dataset.quality
    field.value = data.quality[kind]?.[field.dataset.qualityKey] || ''
  }
  id('outgoing-quality').open = false
  showDialogue('settings-dialog')
  selectSettingsTab(selected)
}

async function checkBackgroundSupport() {
  if (backgroundSupport === undefined) {
    backgroundSupport = null
    const data = media.getState()
    renderBackground(data.background, data.cameraError, data.quality.camera.height)
    const detected = await detectBackgroundSupport().catch(() => ({ webgl: false, webgpu: false }))
    // A failed startup while the check was running takes precedence.
    backgroundSupport ??= detected
  }
  const data = media.getState()
  renderBackground(data.background, data.cameraError, data.quality.camera.height)
}

const imageControls = { denoise: 'background-denoise', autoContrast: 'camera-contrast', whiteBalance: 'camera-white-balance' }

function renderBackground({ mode, blurLevel, outputHeight, status, backend, error }, cameraError, cameraCap) {
  if (status === 'error' && error === 'unavailable') {
    backgroundSupport = { webgl: false, webgpu: false }
  }
  const supported = status === 'active' || backgroundSupport?.webgl || backgroundSupport?.webgpu
  const unavailable = backgroundSupport && !supported
  const hint = id('background-support')
  hint.hidden = !unavailable && backgroundSupport !== null
  text(hint, unavailable ? t('Background effects require WebGL 2 or WebGPU.') :
    backgroundSupport === null ? t('Checking background effects…') : '')
  const picker = id('background-mode')
  for (const option of picker.options) option.disabled = option.value !== 'off' && !supported
  // Keep a saved effect selected even if this device cannot run it. Only
  // choosing Off explicitly may switch the camera to unprocessed video.
  picker.value = mode
  inputPicker.renderBackground(mode, supported, hint.hidden ? '' : hint.textContent)
  id('blur-options').hidden = !supported || mode !== 'blur'
  id('blur-level').value = blurLevel
  id('background-hd').value = String(outputHeight)
  const { height: limit } = backgroundLimits(outputHeight, mode === 'off')
  const processingLimit = mode === 'off' ? Math.max(720, limit) : limit
  const height = Math.min(processingLimit, cameraCap || processingLimit)
  for (const [key, control] of Object.entries(imageControls)) {
    const checkbox = id(control)
    checkbox.checked = !unavailable && backgroundPreference[key] === true
    checkbox.disabled = !supported || (!checkbox.checked && key === 'denoise' && height < 720)
  }
  // These are independent saved limits. Keep the single control with
  // the effect whose resolution it changes, even after a live switch.
  const resolution = id('background-resolution')
  const group = id(mode === 'off' ? 'camera-adjustments' : 'background-controls')
  if (resolution.parentElement !== group) group.append(resolution)
  resolution.hidden = !supported || (mode === 'off' &&
    !Object.keys(imageControls).some(key => backgroundPreference[key]))
  const showImage = supported && mode === 'replace'
  id('background-image-options').hidden = !showImage
  id('background-image-info').hidden = !showImage
  id('background-upload').hidden = !backgroundImage
  const custom = backgroundImage && !backgroundPreference.preset
  id('background-image-name').setAttribute('aria-pressed', String(Boolean(custom)))
  for (const button of id('background-presets').children) {
    button.setAttribute('aria-pressed', String(!custom && button.dataset.preset === (selectedScene?.name ?? 'default')))
  }
  text(id('background-image-name'), backgroundImage?.name || '')
  text(id('background-image-notice'), backgroundImageMessage ? t(backgroundImageMessage) : '')

  const message = id('background-status')
  message.dataset.state = cameraError ? 'error' : status
  message.dataset.renderer = backgroundRenderers[backend] ?? ''
  id('background-retry').hidden = !cameraError && (status !== 'error' || error === 'unavailable')
  if (cameraError) text(message, t(cameraError))
  else if (status === 'loading') text(message, t('Starting camera effects…'))
  else if (status === 'bypassed') text(message, t('Camera on without image adjustments.'))
  else if (mode === 'off' && status === 'error') text(message, t('Camera processing failed. Camera off.'))
  else if (mode === 'off') text(message, '')
  else if (status === 'error') text(message, t(backgroundErrors[error] ?? backgroundErrors.processing))
  else if (unavailable && mode !== 'off') text(message, t(backgroundErrors.unavailable))
  else text(message, '')
}

function sceneBlob() {
  return backgroundPreference.preset ? selectedScene?.blob ?? null : backgroundImage?.blob ?? null
}

function cancelScene() {
  sceneRequest?.abort()
  sceneRequest = null
  id('background-presets').removeAttribute('aria-busy')
}

async function selectScene(name, restoring = false) {
  cancelScene()
  uploadPending = false
  backgroundImageMessage = ''
  const request = new AbortController()
  sceneRequest = request
  let scene = null
  if (name && name !== 'default') {
    id('background-presets').setAttribute('aria-busy', 'true')
    try {
      const response = await readAsset('backgrounds/' + name + '.webp', {
        signal: request.signal, mode: 'same-origin', redirect: 'error'
      })
      if (!response.ok) throw new Error('Missing background')
      const file = await response.blob()
      const blob = file.type === 'image/webp' ? file : file.slice(0, file.size, 'image/webp')
      // Validate before replacing a working image or saving the choice.
      const image = new Image()
      image.src = URL.createObjectURL(blob)
      try { await image.decode() } finally { URL.revokeObjectURL(image.src) }
      if (request.signal.aborted) return
      scene = { name, blob }
    } catch {
      if (request.signal.aborted) return
      cancelScene()
      backgroundImageMessage = 'The background image could not be opened. Choose another image or try Blur.'
      renderMedia()
      return
    }
  }
  cancelScene()
  selectedScene = scene
  if (!restoring) {
    backgroundPreference.preset = name
    rememberBackgroundPreference(backgroundPreference)
  }
  applyBackground()
  renderMedia()
}

function restoreScene() {
  const { mode, preset } = backgroundPreference
  if (clearing || uploadPending || sceneRequest || selectedScene || backgroundImageMessage) return
  if (mode === 'replace' && preset && preset !== 'default') void selectScene(preset, true)
}

function applyBackground() {
  const { mode, blurLevel, denoise, autoContrast, whiteBalance, adjustmentHeight } = backgroundPreference
  // Color and grain alone need no segmentation. Keep a separate ceiling
  // so enabling default color correction doesn't lower desktop HD calls.
  const outputHeight = mode === 'off' ? adjustmentHeight ?? (backgroundLimits().mobile ? 720 : 1080) :
    backgroundPreference.outputHeight
  media?.setBackground({ mode, blurLevel, outputHeight, denoise, autoContrast, whiteBalance, detail: 'auto',
    image: mode === 'replace' ? sceneBlob() : null })
}

function saveBackgroundImage(image, revision) {
  backgroundImageSaves = backgroundImageSaves.then(() => rememberBackgroundImage(image)).catch(() => {
    if (revision !== backgroundImageRevision) return
    backgroundImageMessage = 'This browser could not save the image for future meetings.'
    renderMedia()
  })
}

id('open-join').addEventListener('click', () => openEntryStep('invite', 'invite-input'))
id('back-from-invite').addEventListener('click', () => openEntryStep('home', 'open-join'))

id('invite-form').addEventListener('input', event => {
  if (event.target.id !== 'invite-input') return
  event.target.removeAttribute('aria-invalid')
  setFeedback()
})
id('invite-form').addEventListener('submit', event => {
  event.preventDefault()
  const input = id('invite-input')
  try {
    const value = input.value.trim()
    const pasted = value.startsWith('#') ? new URL(value, location.href) : new URL(value)
    if (!['https:', 'http:'].includes(pasted.protocol) || !readInvite(pasted)) throw new Error()
    // Use the validated fragment on this app's own origin.
    const target = entryUrl(location.href)
    target.hash = pasted.hash
    history.pushState(null, '', target)
    loadLocation()
    id('join-heading').focus()
  } catch {
    input.setAttribute('aria-invalid', 'true')
    setFeedback('Paste the full meeting link, including the part after #.')
    input.focus()
  }
})

id('join-form').addEventListener('submit', event => { event.preventDefault(); void enterMeeting() })
id('display-name').addEventListener('input', renderMedia)
id('preview-mic').addEventListener('click', () => void media.toggleMicrophone())
id('preview-camera').addEventListener('click', () => void media.toggleCamera())
id('exit-waiting').addEventListener('click', () => void goBack())
id('invite-button').addEventListener('click', () => invitations.guest(links))
id('manage-invite').addEventListener('click', () => invitations.organizer(links))
id('first-copy').addEventListener('click', () => void invitations.copyGuest(links))
id('dismiss-first').addEventListener('click', () => {
  if (active) active.dismissed = true
  id('first-invite').hidden = true
  id('invite-button').focus()
})
id('more-button').addEventListener('click', () => showDialogue('more-dialog'))
id('organizer-links').addEventListener('click', () => {
  id('more-dialog').close()
  invitations.organizer(links)
})
id('more-settings').addEventListener('click', () => { id('more-dialog').close(); openSettings() })
id('more-help').addEventListener('click', () => { id('more-dialog').close(); showHelp() })
id('header-people').addEventListener('click', event => choosePanel('people', event.currentTarget))
id('rejoin').addEventListener('click', () => {
  if (postPhase === 'ended' && !invite?.isOrganizer && invite?.mode === 'controlled') {
    // A guest cannot restart an ended call. Let them check the reusable
    // invite and devices without reconnecting or opening the microphone.
    postPhase = null
    setFeedback()
    updateEntry()
    id('join-heading').focus()
    return
  }
  enterMeeting()
})
id('post-copy').addEventListener('click', () => void invitations.copyGuest(links))
function returnHome() {
  if (active || clearing) return
  history.replaceState(null, '', entryUrl(location.href))
  loadLocation()
  id('open-create').focus()
}
id('preview-home').addEventListener('click', () => {
  if (active || closing || clearing) return
  media.releaseCapture()
  returnHome()
})
id('post-home').addEventListener('click', returnHome)
id('another-meeting').addEventListener('click', () => {
  returnHome()
  void invitations.meetNow()
})

id('mic-button').addEventListener('click', async () => {
  const session = active?.session
  if (await media.toggleMicrophone() && session?.state.selfMuted) await session.unmuteSelf()
})
id('camera-button').addEventListener('click', () => void media.toggleCamera())
id('screen-button').addEventListener('click', () => {
  const { local, pending } = media.getState()
  if (local.screen || pending.has('screen')) void media.toggleScreen()
  else {
    id('share-audio').checked = false
    showDialogue('share-dialog')
  }
})
id('stop-sharing').addEventListener('click', () => {
  if (media.getState().local.screen) {
    id('screen-button').focus()
    void media.toggleScreen()
  }
})
id('reaction-hand').addEventListener('click', () => {
  if (active?.session?.state.phase !== 'active' || active.exiting) return
  if (id('reactions-dialog').open) id('reactions-dialog').close()
  const raised = !media.getState().handRaised
  media.setHandRaised(raised)
  id('notices').querySelector('[data-own-hand]')?.remove()
  notify(t(raised ? 'Hand raised' : 'Hand lowered'), 2200).dataset.ownHand = ''
})
id('start-share').addEventListener('click', () => {
  id('share-dialog').close()
  void media.toggleScreen({ audio: id('share-audio').checked })
})
id('settings-button').addEventListener('click', () => openSettings())
id('entry-settings').addEventListener('click', () => openSettings())
function showHelp() {
  id('clear-data').hidden = Boolean(active || closing)
  id('clear-after-leave').hidden = !id('clear-data').hidden
  text(id('help-status'), '')
  showDialogue('help-dialog')
  document.querySelector('#help-dialog .help-content').scrollTop = 0
}
id('entry-help').addEventListener('click', showHelp)
id('settings-help').addEventListener('click', showHelp)
id('waiting-help').addEventListener('click', () => {
  showHelp()
  const section = id('connection-help')
  section.open = true
  section.querySelector('summary').focus({ preventScroll: true })
  section.scrollIntoView({ block: 'start' })
})
for (const button of document.querySelectorAll('[data-diagnostics]')) {
  button.addEventListener('click', () => {
    try {
      downloadDiagnostics({
        version, timing: active?.startupTiming.read(), connections: media.connectionSnapshot(), history: active?.health,
        relays: active ? relayStatus() : null, failures: active?.failures.size,
        discoveryFailed: active?.discoveryFailed, callFailed: Boolean(active?.session?.activeCall.error),
      })
    } catch {
      const message = 'The report could not be saved.'
      if (id('help-dialog').open) text(id('help-status'), t(message))
      else notify(message)
    }
  })
}
id('clear-data').addEventListener('click', () => {
  if (active || closing || clearing) return
  id('clear-error').hidden = true
  id('clear-keys').hidden = !configured('openai') && !configured('openrouter')
  id('clear-recordings').hidden = !recordings.hasAudio()
  showDialogue('clear-dialog')
})
id('clear-dialog').addEventListener('cancel', event => { if (clearing) event.preventDefault() })
id('confirm-clear').addEventListener('click', async () => {
  if (active || closing || clearing) return
  clearing = true
  for (const button of id('clear-dialog').querySelectorAll('button')) button.disabled = true
  backgroundImageRevision++
  cancelScene()
  media.releaseCapture()
  discardPreviewKeys?.()
  discardPreviewKeys = null
  clearTemporaryKeys()
  inputPicker.forget()
  // One unavailable storage API must not prevent clearing the others.
  const cleared = await Promise.all([clearMeetingData(backgroundImageSaves), recordings.clear()])
  if (cleared.every(Boolean)) {
    // A fragment-only navigation would leave the previous tab's in-memory data intact.
    history.replaceState({ cleared: true }, '', entryUrl(location.href))
    location.reload()
    return
  }
  clearing = false
  for (const button of id('clear-dialog').querySelectorAll('button')) button.disabled = false
  id('clear-error').hidden = false
})
for (const tab of settingsTabs) tab.addEventListener('click', () => selectSettingsTab(tab))
function navigateTabs(event, tabs, select) {
  if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
  const index = tabs.indexOf(event.target)
  if (index === -1) return
  const last = tabs.length - 1
  const backwards = document.documentElement.dir === 'rtl' ? 1 : -1
  const offsets = { ArrowLeft: backwards, ArrowRight: -backwards }
  const offset = offsets[event.key]
  if (event.key !== 'Home' && event.key !== 'End' && !offset) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : (index + offset + last + 1) % (last + 1)
  select(tabs[next])
}
id('settings-tabs').addEventListener('keydown', event => navigateTabs(event, settingsTabs, selectSettingsTab))
function selectBackground(mode) {
  const picker = id('background-mode')
  if (![...picker.options].some(option => option.value === mode && !option.disabled)) {
    picker.value = backgroundPreference.mode
    return
  }
  if (mode === backgroundPreference.mode) return
  picker.value = mode
  cancelScene()
  backgroundImageMessage = ''
  backgroundPreference.mode = mode
  rememberBackgroundPreference(backgroundPreference)
  applyBackground()
  restoreScene()
}
id('background-mode').addEventListener('change', event => selectBackground(event.target.value))
id('blur-level').addEventListener('change', event => {
  backgroundPreference.blurLevel = event.target.value
  rememberBackgroundPreference(backgroundPreference)
  applyBackground()
})
for (const [key, control] of Object.entries(imageControls)) {
  id(control).addEventListener('change', event => {
    backgroundPreference[key] = event.target.checked
    rememberBackgroundPreference(backgroundPreference)
    applyBackground()
  })
}
id('background-hd').addEventListener('change', event => {
  const key = backgroundPreference.mode === 'off' ? 'adjustmentHeight' : 'outputHeight'
  backgroundPreference[key] = Number(event.target.value)
  rememberBackgroundPreference(backgroundPreference)
  applyBackground()
})
id('background-retry').addEventListener('click', () => {
  id('background-mode').focus()
  void media.retryBackground()
})
for (const button of id('background-presets').children) {
  button.addEventListener('click', () => {
    backgroundImageRevision++
    void selectScene(button.dataset.preset)
  })
}
id('background-image-name').addEventListener('click', () => {
  backgroundImageRevision++
  void selectScene(undefined)
})
id('background-image-choose').addEventListener('click', () => id('background-image-file').click())
id('background-image-file').addEventListener('change', async event => {
  const [file] = event.target.files
  event.target.value = ''
  if (!file) return
  cancelScene()
  uploadPending = true
  const revision = ++backgroundImageRevision
  backgroundImageMessage = ''
  renderMedia()
  try {
    const image = await prepareBackgroundImage(file)
    if (revision !== backgroundImageRevision) return
    backgroundImage = image
    saveBackgroundImage(image, revision)
    void selectScene(undefined)
  } catch {
    if (revision !== backgroundImageRevision) return
    uploadPending = false
    backgroundImageMessage = 'This image could not be opened. Choose a JPG, PNG, or WebP image.'
  }
  renderMedia()
})
id('background-image-remove').addEventListener('click', () => {
  uploadPending = false
  backgroundImage = null
  backgroundImageMessage = ''
  saveBackgroundImage(null, ++backgroundImageRevision)
  id('background-image-choose').focus()
  applyBackground()
  renderMedia()
})
id('keyboard-shortcuts-button').addEventListener('click', () => showDialogue('shortcuts-dialog'))
try { shortcutsEnabled.checked = localStorage.getItem(keyboardShortcutsKey) !== 'off' } catch { /* Shortcuts also work without storage. */ }
updateShortcutHints()
function renderShortcutList() {
  const list = id('shortcut-list')
  list.replaceChildren()
  for (const [keys, action] of [
    ['?', 'Open keyboard shortcuts'],
    [t('Hold Space'), 'Push to talk'],
    ...Array.from(toolbarShortcuts, ([key, [, label]]) => [`Shift + ${key.toUpperCase()}`, label]),
  ]) {
    const term = document.createElement('dt')
    const key = document.createElement('kbd')
    const description = document.createElement('dd')
    key.textContent = keys
    description.textContent = t(action)
    term.append(key)
    list.append(term, description)
  }
}
renderShortcutList()
shortcutsEnabled.addEventListener('change', () => {
  if (!shortcutsEnabled.checked) releasePushToTalk()
  updateShortcutHints()
  renderMedia()
  try { localStorage.setItem(keyboardShortcutsKey, shortcutsEnabled.checked ? 'on' : 'off') } catch { /* The preference is still active. */ }
})
id('people-connections').addEventListener('toggle', event => { if (event.currentTarget.open) renderConnections() })
id('receive-camera').addEventListener('change', event => media.setReceiving('camera', event.target.checked))
id('receive-screen').addEventListener('change', event => media.setReceiving('screen', event.target.checked))
for (const setting of ['keep-awake', 'hide-self', 'hardware-encoding', 'keep-people-in-frame', 'data-saver']) {
  const field = id(setting)
  const key = 'ps-web-tools-meeting-' + setting
  try {
    const value = localStorage.getItem(key)
    if (value === 'on' || value === 'off') field.checked = value === 'on'
  } catch { /* Use the default for this tab. */ }
  field.addEventListener('change', () => {
    if (setting === 'hide-self') renderMedia()
    if (setting === 'hardware-encoding') media.setHardwareEncoding(field.checked)
    if (setting === 'data-saver') media.setDataSaver(field.checked)
    if (setting === 'keep-people-in-frame') view.setAutoFraming(field.checked)
    try { localStorage.setItem(key, field.checked ? 'on' : 'off') } catch { /* Keep the choice for this tab. */ }
  })
}
view.setAutoFraming(id('keep-people-in-frame').checked)
const autoPin = id('auto-pin-screen-shares')
const compactKey = 'ps-web-tools-meeting-compact-toolbar'
const compact = id('compact-toolbar')
try { compact.checked = localStorage.getItem(compactKey) === 'on' } catch { /* Optional preference. */ }
function compactToolbar() {
  document.body.classList.toggle('compact-toolbar', compact.checked)
  renderMedia()
}
compact.addEventListener('change', () => {
  try { localStorage.setItem(compactKey, compact.checked ? 'on' : 'off') } catch { /* Use for this page. */ }
  compactToolbar()
})
document.body.classList.toggle('compact-toolbar', compact.checked)

try { autoPin.checked = localStorage.getItem(autoPinScreenSharesKey) !== 'off' } catch { /* The setting also works without storage. */ }
view.autoPinScreenShares(autoPin.checked)
autoPin.addEventListener('change', () => {
  view.autoPinScreenShares(autoPin.checked)
  try { localStorage.setItem(autoPinScreenSharesKey, autoPin.checked ? 'on' : 'off') } catch { /* The view setting is still active. */ }
})
const metrics = id('show-video-metrics')
try { metrics.checked = localStorage.getItem(videoMetricsKey) === 'on' } catch { /* The setting also works without storage. */ }
view.showVideoMetrics(metrics.checked)
metrics.addEventListener('change', () => {
  media.setVideoMetrics(metrics.checked)
  view.showVideoMetrics(metrics.checked)
  try { localStorage.setItem(videoMetricsKey, metrics.checked ? 'on' : 'off') } catch { /* The view setting is still active. */ }
})
id('music-mode').addEventListener('change', event => void media.setMusicMode(event.target.checked))
for (const input of document.querySelectorAll('[data-processing]')) {
  input.addEventListener('change', () => void media.setProcessing(input.dataset.processing, input.checked))
}

const panelTabs = [...id('panel-tabs').querySelectorAll('[role="tab"]')]
for (const tab of panelTabs) {
  const panel = tab.dataset.panel
  id(`dock-${panel}`).addEventListener('click', event => choosePanel(panel, event.currentTarget))
  tab.addEventListener('click', () => choosePanel(panel))
}
id('panel-tabs').addEventListener('keydown', event => navigateTabs(event, panelTabs, tab => {
  choosePanel(tab.dataset.panel)
  tab.focus()
}))
id('close-panel').addEventListener('click', closePanel)
id('chat-form').addEventListener('submit', sendChat)
id('chat-form').addEventListener('keydown', event => {
  if (event.target.id !== 'chat-input') return
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 ||
    window.matchMedia('(pointer: coarse)').matches) return
  event.preventDefault()
  id('chat-form').requestSubmit()
})
const fileOffers = setupFileOffers({ getRun: () => active, callState, connectedFileRecipients, notify })
id('live-admission').addEventListener('change', event => void active?.session?.setAdmission(event.target.value))
id('lock-entry').addEventListener('change', event => void active?.session?.setLocked(event.target.checked))

id('leave-button').addEventListener('click', () => {
  const run = active
  if (!run?.session || run.exiting) return
  const organizer = run.session.state.isOrganizer
  id('end-meeting').hidden = !organizer
  text(id('leave-description'), t(organizer
    ? 'Leave to keep the call open for others, or end it for everyone.'
    : 'You can rejoin with your invite link.'))
  showDialogue('leave-dialog')
})
id('leave-only').addEventListener('click', () => { id('leave-dialog').close(); void goBack() })
id('end-meeting').addEventListener('click', async () => {
  id('leave-dialog').close()
  const run = active
  if (run?.session?.state.isOrganizer) {
    media.releaseCapture()
    if (await run.session.end()) return
  }
  notify('End meeting is available from the active organizer link.')
})

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => id(button.dataset.close).close())
}
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', restoreDialogFocus)
window.addEventListener('hashchange', async () => {
  const target = location.href
  await goBack()
  if (location.href === target) loadLocation()
})
window.addEventListener('pagehide', () => {
  clearInvitePaste()
  discardPreviewKeys?.()
  discardPreviewKeys = null
  void goBack({ disconnect: true })
})
for (const event of ['offline', 'online']) window.addEventListener(event, () => active?.health.mark(event))
document.addEventListener('resume', () => active?.health.mark('resume'))
document.addEventListener('visibilitychange', () => {
  active?.health.mark(document.hidden ? 'hidden' : 'visible')
  if (document.hidden) releasePushToTalk()
  else renderMedia()
})
window.addEventListener('resize', renderMedia)
for (const type of ['loadstart', 'loadeddata', 'playing']) {
  document.addEventListener(type, event => active?.startupTiming.observeMedia(event), true)
}
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault()
  installPrompt = event
  id('install-button').hidden = false
})
id('install-button').addEventListener('click', async () => {
  if (!installPrompt) return
  await installPrompt.prompt()
  installPrompt = null
  id('install-button').hidden = true
})
window.addEventListener('appinstalled', () => { id('install-button').hidden = true })

window.addEventListener('meeting-languagechange', () => {
  updateShortcutHints()
  renderShortcutList()
  mountQualityFields()
  view.refreshLanguage()
  setFeedback(entryFeedback.message, entryFeedback.reason, entryFeedback.values)
  if (!active) updateEntry()
  else if (active.session?.state.phase !== 'active') {
    const state = active.session?.state
    if (state?.phase === 'waiting') waiting(...formatWait(state))
    else waiting('Connecting to the meeting', 'Finding the people who opened this link.')
    renderConnections()
  } else {
    const title = callTitle(active.invite)
    text(id('call-title'), title)
    id('call-title').title = title
    updatePageTitle(active.invite)
    view.setFileRecipients(connectedFileRecipients(callState(active.session), active.allowed))
  }
  renderMedia()
})

mountQualityFields()
freshMedia()
void readBackgroundImage().then(image => {
  if (!image || backgroundImageRevision) return
  backgroundImage = image
  applyBackground()
  renderMedia()
}).catch(() => {})
loadLocation()
id('entry-loading').hidden = true
id('entry-help').hidden = false
if (history.state?.cleared === true && !location.hash) {
  history.replaceState(null, '', location.href)
  notify('Saved data cleared.')
}
if (!embedded && location.protocol !== 'file:' && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {})
}
