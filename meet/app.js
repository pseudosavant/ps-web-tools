import { createInvite, inviteLinks, isToken, newToken, readInvite } from './invite.js'
import { clearMeetingData, downloadDiagnostics } from './privacy-tools.js'
import { clearGuestQr, renderGuestQr } from './invite-qr.js'
import { createSession } from './session.js'
import { connectMeeting, clearMeetingIdentity, prepareLobby, prepareVideoEncoder, relayStatus } from './transport.js'
import { MeetingMedia } from './media.js'
import { createInputPicker } from './input-picker.js'
import { backgroundLimits } from './mobile.js'
import { createTransfers } from './transfers.js'
import { CallView, initials, setControlTitle } from './call-view.js'
import { initializeLocalization, locale, t } from './i18n.js'
import { createStartupTiming, renderStartupTiming } from './startup-timing.js'
import { prepareBackgroundImage, readBackgroundImage, readBackgroundPreference, rememberBackgroundImage, rememberBackgroundPreference } from './background-settings.js'

await initializeLocalization()

const id = name => document.getElementById(name)
const version = '0.1.0-beta.4'
for (const label of document.querySelectorAll('[data-version]')) label.textContent = 'v' + version
const endedPhases = new Set(['declined', 'removed', 'ended', 'left', 'disconnected'])
const videoKinds = ['camera', 'screen']
const videoMetricsKey = 'ps-web-tools-meeting-video-metrics'
const autoPinScreenSharesKey = 'ps-web-tools-meeting-auto-pin-screen-shares'
const lastDisplayNameKey = 'ps-web-tools-meeting-display-name'
const keyboardShortcutsKey = 'ps-web-tools-meeting-keyboard-shortcuts'
const shortcutsEnabled = id('enable-keyboard-shortcuts')
const settingsTabs = [...id('settings-tabs').querySelectorAll('[role="tab"]')]
const backgroundPreference = readBackgroundPreference()
const backgroundErrors = {
  unavailable: 'Background effects are unavailable in this browser. Choose Off to use the camera here.',
  'camera-frame': 'Room to Meet could not read frames from your camera.',
  model: 'The background model could not load. Check your connection and retry.',
  image: 'The background image could not be opened. Choose another image or try Blur.',
  processing: 'The background effect stopped processing video.',
}
const toolbarShortcuts = new Map([
  ['m', ['mic-button', 'Toggle microphone']],
  ['v', ['camera-button', 'Toggle camera']],
  ['s', ['screen-button', 'Share or stop sharing your screen']],
  ['c', ['dock-chat', 'Chat']],
  ['p', ['dock-people', 'People']],
  ['d', ['dock-files', 'Files']],
  ['f', ['fullscreen-call', 'Toggle fullscreen']],
  ['g', ['settings-button', 'Settings']],
  ['i', ['invite-button', 'Invite people']],
  ['l', ['leave-button', 'Open the leave confirmation']],
])
const hostSettings = {
  height: ['Resolution', '{value}p', [360, 540, 720, 1080, 1440]],
  frameRate: ['Frame rate', '{value} fps', [10, 15, 24, 30, 60]],
  bitrate: ['Bitrate', '{value} kbps', [250, 500, 1000, 1800, 3000, 5000]],
}

let invite = null
let discardPreviewKeys = null
let entryStep = 'home'
let active = null
let links = null
let displayedLinks = null
let media = null
let installPrompt = null
let closing = null
let clearing = false
let spaceHeld = false
let backgroundImage = null
let backgroundImageMessage = ''
let backgroundImageRevision = 0
let backgroundImageSaves = Promise.resolve()
let entryFeedback = { message: '', reason: '', values: {} }
const view = new CallView({
  onPin: renderMedia,
  onPersonAction: performPersonAction,
  onFileAction: performFileAction,
})
const inputPicker = createInputPicker({
  getMedia: () => media,
  showDialogue,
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
  note.textContent = t(message)
  const group = id('notices')
  if (group.children.length === 4) group.firstElementChild.remove()
  group.append(note)
  setTimeout(() => note.remove(), duration)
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
  else if (!id('create-form').hidden) document.querySelector('#create-form button[value="later"]').focus()
  else if (!id('invite-form').hidden) id('invite-input').focus()
  else id('open-join').focus()
}

function setFeedback(message = '', reason = '', values = {}) {
  entryFeedback = { message, reason, values }
  text(id('entry-feedback'), t(message, values))
}

function freshMedia() {
  releasePushToTalk()
  const choices = media?.getState().inputDevices
  media?.dispose()
  media = new MeetingMedia({
    isAdmitted: peerId => active?.session?.activeCall.canShare(peerId) === true,
    getSessionId: () => active?.session?.sessionId,
  })
  // Carry choices through a rejoin in this tab. Device IDs never need storage.
  for (const [kind, choice] of Object.entries(choices ?? {})) {
    if (choice) void media.setInputDevice(kind, choice)
  }
  media.addEventListener('notice', event => {
    // Camera errors already have a live status in the preview and camera settings.
    if (event.target !== media) return
    if ((!id('entry').hidden && !id('join-form').hidden) ||
        (id('settings-dialog').open && !id('camera-settings').hidden)) {
      const { cameraError } = media.getState()
      if (cameraError && t(cameraError) === event.detail) return
    }
    notify(event.detail)
  })
  media.addEventListener('change', renderMedia)
  media.setVideoMetrics(metrics.checked)
  media.addEventListener('speakingchange', event => {
    if (event.target === media && active && !active.exiting) view.renderSpeaking(event.detail)
  })
  media.addEventListener('statschange', event => {
    if (event.target !== media || !active || active.exiting) return
    const connectionsVisible = view.panel === 'people' && id('people-connections').open
    if (!connectionsVisible && !active.failures.size && !metrics.checked) return
    const data = media.getState()
    if (metrics.checked) view.renderMetrics(data)
    if (connectionsVisible || active.failures.size) renderConnections(data)
  })
  applyBackground()
  renderMedia()
}

function showCall(visible) {
  id('entry').hidden = visible
  id('call').hidden = !visible
  id('entry-settings').hidden = visible
  id('call-info').hidden = !visible
  id('call-actions').hidden = !visible
  document.body.classList.toggle('is-in-call', visible)
}

function updateEntry() {
  showCall(false)
  const home = !invite && entryStep === 'home'
  id('entry').dataset.step = invite ? 'preview' : entryStep
  id('entry-actions').hidden = !home
  id('entry-benefits').hidden = !home
  id('create-form').hidden = !!invite || entryStep !== 'create'
  updateRoomOptions()
  id('invite-form').hidden = !!invite || entryStep !== 'invite'
  id('join-form').hidden = !invite
  id('waiting').hidden = true
  id('join-button').disabled = Boolean(closing)
  id('manage-invite').hidden = !invite?.isOrganizer
  text(id('entry-title'), invite ? displayMeetingTitle(invite.title) : t('Free private video calls.'))
  text(id('entry-description'), !invite
    ? t('No ads, subscriptions, or apps to install.')
    : invite.isOrganizer ? t('This private link lets you open and manage the call. Participants connect directly through their browsers.')
      : t('Choose whether to turn on your mic and camera before joining. Audio, video, chat, and files use encrypted, direct connections between browsers.'))
  text(id('join-heading'), t(invite?.isOrganizer ? 'Start as organizer' : 'Ready to join?'))
  text(id('join-button'), t(invite?.isOrganizer ? 'Start meeting' : 'Join meeting'))
  id('display-name').placeholder = t(invite?.isOrganizer ? 'Organizer' : 'Guest')
  updatePageTitle(invite)
  renderMedia()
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
  const input = id('invite-input')
  input.value = ''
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
  displayedLinks = null
  invite = null
  entryStep = 'home'
  setFeedback()
  try {
    invite = readInvite()
    if (invite) links = inviteLinks(invite, new URL('./', location.href))
    else if (location.hash) setFeedback('This invite could not be read. Check the full link in the invitation.')
  } catch (error) {
    setFeedback(error.message)
  }
  try {
    const name = localStorage.getItem(lastDisplayNameKey) ?? ''
    for (const field of [id('display-name'), id('creator-name')]) field.value = name.slice(0, field.maxLength)
  } catch { /* Joining and creating also work without storage. */ }
  updateEntry()
  if (invite && globalThis.crypto?.subtle) discardPreviewKeys = prepareLobby(invite)
}

function meetingName(typed = id('display-name').value.trim()) {
  return typed || t(invite?.isOrganizer ? 'Organizer' : 'Guest')
}

function waiting(title, description = '', spinning = true) {
  const first = id('waiting').hidden
  id('entry-actions').hidden = true
  id('create-form').hidden = true
  id('invite-form').hidden = true
  id('join-form').hidden = true
  id('preview-video').srcObject = null
  id('waiting').hidden = false
  id('waiting-indicator').hidden = !spinning
  text(id('waiting-heading'), t(title))
  text(id('waiting-description'), t(description))
  text(id('exit-waiting'), t(active ? 'Cancel joining' : 'Go back'))
  if (first && !document.querySelector('dialog[open]')) id('waiting-heading').focus()
}

function showLinks(saved = false, set = links) {
  if (!set) return
  displayedLinks = set
  text(id('links-title'), t(saved ? 'Meeting link ready' : 'Invite people'))
  id('guest-link').value = set.guestUrl
  renderGuestQr(set.guestUrl, saved)
  id('private-link-section').hidden = !set.organizerUrl
  id('private-copy-field').hidden = true
  id('private-copy-value').value = ''
  text(id('link-feedback'), '')
  showDialogue('links-dialog')
  id('links-dialog').scrollTop = 0
}

async function copyLink(kind) {
  const privateLink = kind === 'organizerUrl'
  const shown = displayedLinks
  const value = shown?.[kind]
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    if (displayedLinks === shown && id('links-dialog').open) {
      text(id('link-feedback'), t(privateLink ? 'Private start link copied.' : 'Guest link copied.'))
    }
  } catch {
    if (displayedLinks !== shown || !id('links-dialog').open) return
    const input = id(privateLink ? 'private-copy-value' : 'guest-link')
    if (privateLink) id('private-copy-field').hidden = false
    input.value = value
    input.focus()
    input.select()
    text(id('link-feedback'), t('Copy the selected link.'))
  }
}

function formatWait(state) {
  if (state.waitingReason === 'organizer') return ['Waiting for the organizer', 'The meeting opens when the organizer starts it from their private link.']
  if (state.waitingReason === 'locked') return ['Entry is locked', 'You can join when the organizer opens entry.']
  return ['Waiting for approval', 'Someone in the meeting will be able to admit you.']
}

function reportRoomError(run, error) {
  if (active !== run) return
  if (error.code === 'relay-failed') {
    run.discoveryFailed = true
    if (id('call').hidden) setFeedback('Room discovery is temporarily unavailable. The app will keep retrying.', 'discovery')
    else notify('Room discovery is temporarily unavailable.')
  } else if (error.code === 'peer-connect-failed') {
    const person = callState(run.session)?.participants.find(item => item.peerId === error.peerId || item.lobbyPeerId === error.peerId)
    const peer = person?.name || error.peerId?.slice(0, 7) || t('A participant')
    const message = 'A direct connection to {peer} could not be established.'
    run.failures.set(error.peerId, { message, values: { peer } })
    if (id('call').hidden) setFeedback(message, 'peer-connection', { peer })
    else notify(t(message, { peer }))
  } else if (error.code === 'handshake-failed') {
    run.failures.set(error.peerId, { message: 'A connection was blocked because peer verification failed.' })
    if (id('call').hidden) setFeedback('A connection was blocked because peer verification failed.')
  }
  if (run.failures.size > 12) run.failures.delete(run.failures.keys().next().value)
  renderConnections()
}

function releaseRun(run) {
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
        if (!active) id('join-button').disabled = false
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
  updateEntry()
  const messages = {
    ended: 'The organizer ended this call. The invite can be used for the next meeting.',
    removed: 'You were removed from the meeting.',
    declined: 'Your request to join was declined.',
  }
  setFeedback(messages[phase])
  id(invite ? 'join-heading' : 'open-join').focus()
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
  run.fileSelection = null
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
  return {
    ...state,
    selfPeerId: call.selfPeerId ?? state.selfPeerId,
    participants: state.participants.map(person => {
      const peerId = person.isSelf ? call.selfPeerId : call.peerIdFor(person.userId)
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
    releasePushToTalk()
    run.recentMessages.clear()
    view.reset()
  }
  run.sessionId = state.sessionId
  run.startupTiming.mark('admitted')
  syncCallTransport(run, call.room)
  showCall(true)
  text(id('call-title'), displayMeetingTitle(run.invite.title))
  id('call-title').title = displayMeetingTitle(run.invite.title)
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
  setFeedback()
  const run = {
    invite, allowed: new Set(), failures: new Map(), recentMessages: new Set(), unsubscribers: [],
    callRoom: null, callUnsubscribers: [], startupTiming: createStartupTiming(),
    connectionSetup: new AbortController(), discoveryFailed: false, wasMuted: false,
  }
  const typedName = id('display-name').value.trim()
  const name = meetingName(typedName)
  try { localStorage.setItem(lastDisplayNameKey, typedName) } catch { /* The current name is still used. */ }
  active = run
  waiting('Connecting to the meeting', 'Finding the people who opened this link.')
  run.setup = connectRun(run, name, justCreated)
}

async function connectRun(run, name, justCreated) {
  try {
    const { room, releaseIdentity, organizerKeys, joinCall } = await connectMeeting(run.invite, {
      signal: run.connectionSetup.signal, timing: run.startupTiming,
    })
    run.room = room
    run.releaseIdentity = releaseIdentity
    if (run.exiting) return
    run.unsubscribers.push(room.onError(error => reportRoomError(run, error)))
    const session = await createSession(room, run.invite, {
      name, organizerKeys, joinCall,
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
  view.addChat('You', message, true)
  try {
    await run.chat.send({ sessionId: state.sessionId, id: newToken(), text: message }, { target: targets })
  } catch {
    if (active === run) notify('A connection changed while sending. The message may have missed someone.')
  }
}

function choosePanel(name, toggle = false) {
  if (active?.session?.state.phase !== 'active') return
  const panel = toggle && view.panel === name ? null : name
  view.setPanel(panel, { enter: toggle })
  if (view.panel === 'people') renderConnections()
  if (toggle && !panel) id(`dock-${name}`).focus()
  if (!toggle && window.matchMedia('(max-width: 850px)').matches && panel) {
    id('side-panel').scrollIntoView({ block: 'nearest' })
  }
}

async function performPersonAction(action, peerId) {
  const session = active?.session
  if (!session) return
  if (action === 'playback') {
    media.setOutputMuted(peerId, !media.getState().outputMuted.has(peerId))
    return
  }
  try {
    const userId = action === 'admit' || action === 'decline' ? null : session.activeCall.userIdFor(peerId)
    const lobbyPeerId = userId && session.state.participants.find(person => person.userId === userId)?.peerId
    if (!await session[action]?.(lobbyPeerId || peerId)) notify('This participant or room setting has changed.')
  } catch {
    notify('The room action could not be completed.')
  }
}

function performFileAction(action, id) {
  const transfers = active?.transfers
  if (transfers) void Promise.resolve(transfers[action]?.(id)).catch(() => notify('The file action could not be completed.'))
}

function openFilePicker(event) {
  event.preventDefault()
  const run = active
  const state = callState(run?.session)
  if (!run?.transfers || run.exiting || state?.phase !== 'active') return
  const recipient = id('file-recipient').value
  if (!recipient) return
  const people = connectedFileRecipients(state, new Set(run.session.activeCall.targets()))
  const targets = (recipient === 'everyone' ? people : people.filter(person => person.peerId === recipient))
    .map(({ peerId, userId }) => ({ peerId, userId }))
  if (!targets.length) {
    notify('No selected recipient is connected.')
    return
  }
  run.fileSelection = { recipient, targets, sessionId: state.sessionId, room: run.callRoom }
  const input = id('file-input')
  input.value = ''
  input.click()
}

function offerPickedFile(event) {
  const run = active
  const state = callState(run?.session)
  const choice = run?.fileSelection
  if (run) run.fileSelection = null
  const file = event.currentTarget.files[0]
  event.currentTarget.value = ''
  if (!file || !choice || !run.transfers || state?.phase !== 'active') return
  if (state.sessionId !== choice.sessionId || run.callRoom !== choice.room || id('file-recipient').value !== choice.recipient) {
    notify('The file audience changed. Choose a recipient and offer the file again.')
    return
  }
  const allowed = new Map(connectedFileRecipients(state, new Set(run.session.activeCall.targets())).map(person => [person.peerId, person.userId]))
  const targets = choice.targets.filter(({ peerId, userId }) => userId && allowed.get(peerId) === userId).map(person => person.peerId)
  try {
    const offers = run.transfers.offer(file, targets)
    if (!offers.length) {
      notify('No selected recipient is connected.')
      return
    }
    if (offers.length < choice.targets.length) notify('Some recipients could not receive an offer. Check the transfer list.')
  } catch (error) {
    notify(error.message)
  }
}

function setPressed(button, enabled, iconName) {
  button.setAttribute('aria-pressed', String(enabled))
  if (iconName) button.firstElementChild.className = `icon icon-${iconName}`
}

function setCaptureBusy(button, busy, available = true) {
  button.disabled = !available || Boolean(active?.exiting)
  if (busy && !button.disabled) button.setAttribute('aria-disabled', 'true')
  else button.removeAttribute('aria-disabled')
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
  const microphone = Boolean(data.local.audio)
  const camera = data.cameraOn
  const sharing = Boolean(data.local.screen)
  const cameraInterrupted = Boolean(data.interrupted?.has('camera'))
  const startingBackground = data.background.status === 'loading'
  const failedBackground = data.background.status === 'error'

  for (const button of [id('preview-mic'), id('mic-button')]) {
    setPressed(button, microphone, microphone ? 'mic' : 'mic-off')
    setCaptureBusy(button, data.pending.has('audio') && !microphone)
  }
  const micButton = id('mic-button')
  if (data.pushToTalkActive) micButton.title = t('Release Space to mute.')
  else setControlTitle(micButton, t('Toggle mic'), shortcutsEnabled.checked ? t('Hold Space to talk.') : '')
  for (const button of [id('preview-camera'), id('camera-button')]) {
    setPressed(button, camera, camera ? 'camera' : 'camera-off')
    setCaptureBusy(button, data.pending.has('camera') && !camera)
  }
  setControlTitle(id('camera-button'), t(camera ? 'Turn off camera' : 'Turn on camera'))
  text(id('preview-avatar'), initials(meetingName()))
  const preview = id('preview-video')
  const previewStream = id('entry').hidden || id('join-form').hidden ? null : data.local.camera
  if (preview.srcObject !== previewStream) preview.srcObject = previewStream
  preview.hidden = !previewStream
  id('preview-avatar').hidden = Boolean(previewStream)
  const previewStatus = failedBackground ? 'Background effect failed. Camera off.' :
    startingBackground ? 'Starting background effect…' : 'Camera temporarily paused'
  text(id('preview-camera-status'), t(data.cameraError ?? previewStatus))
  id('preview-camera-status').hidden = !data.cameraError && !failedBackground && !startingBackground && !cameraInterrupted
  setPressed(id('screen-button'), sharing)
  setCaptureBusy(id('screen-button'), data.pending.has('screen'), data.screenAvailable)
  id('screen-note').hidden = data.screenAvailable
  if (data.screenAvailable) setControlTitle(id('screen-button'), t(sharing ? 'Stop sharing screen' : 'Share screen'))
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
  renderBackground(data.background, data.cameraError)
  inputPicker.render(data)

  const state = callState(active?.session)
  if (state?.phase !== 'active') return
  view.renderTiles(state, data)
  view.renderPeople(state, data)
  const stageWidth = id('stage').clientWidth
  const manyTiles = id('tiles').childElementCount > Math.max(2, Math.floor(stageWidth / 230))
  const focusedTile = view.fullscreenTile || view.pinned
  for (const peerId of active.session.activeCall.targets()) {
    for (const kind of videoKinds) {
      const demand = focusedTile === `${peerId}/${kind}` ? 'pinned' : focusedTile || manyTiles ? 'thumbnail' : 'normal'
      media.setTileQuality(peerId, kind, demand)
    }
  }
  renderConnections(data, state)
}

function setConnectionWarning(visible) {
  const warning = id('people-connection-warning')
  warning.hidden = !visible
  id('people-connection-dot').dataset.state = visible ? 'warning' : 'good'
  for (const control of [id('dock-people'), document.querySelector('[data-panel="people"]')]) {
    control.toggleAttribute('data-connection-warning', visible)
    control.setAttribute('aria-describedby', visible ? `waiting-announcement ${warning.id}` : 'waiting-announcement')
  }
}

function resetConnectionsPanel() {
  id('people-connections').open = false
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
  const connections = (data ?? media.getState()).connections
  const targets = run.allowed.size
  for (const peerId of run.failures.keys()) {
    if (run.allowed.has(peerId) && connections.get(peerId)?.state === 'connected') run.failures.delete(peerId)
  }
  const callError = run.session?.activeCall.error
  setConnectionWarning(Boolean(run.discoveryFailed || callError || run.failures.size))
  const feedback = id('connection-feedback')
  feedback.hidden = !run.discoveryFailed && !callError
  text(feedback, callError ? t(callError) :
    run.discoveryFailed ? t('The discovery relays are temporarily unavailable. The app will keep retrying.') : '')
  if (state?.phase === 'active') {
    const count = state.participants.length
    const countLabel = count === 1 ? t('Only you') : t({ one: '{count} person', other: '{count} people' }, { count })
    const connectionLabel = targets ? t({ one: '{count} direct connection', other: '{count} direct connections' }, { count: targets })
      : t(callError || (run.discoveryFailed ? 'Discovery unavailable' : 'Ready for others'))
    const roomMute = state.selfMuted ? t('{name} muted you', { name: state.selfMutedBy || t('A participant') }) : ''
    text(id('call-status'), [countLabel, connectionLabel, roomMute].filter(Boolean).join(' · '))
  }
  if (view.panel !== 'people' || !id('people-connections').open) return
  renderStartupTiming(id('startup-timing'), run.startupTiming, t, locale())
  text(id('relay-status'), ready ? t('{ready} of {total} discovery relays connected.', { ready, total }) : t('Searching for a public discovery relay.'))
  const list = id('connections-list')
  const lines = []
  const failures = new Map(run.failures)
  for (const person of state?.participants ?? []) {
    if (person.peerId === state.selfPeerId) continue
    const stats = connections.get(person.peerId)
    const failure = failures.get(person.peerId)
    if (failure) {
      lines.push(t(failure.message, failure.values))
      failures.delete(person.peerId)
      continue
    }
    const route = stats?.route === 'direct' ? 'Direct connection' : stats?.route === 'relay' ? 'Relayed connection' : 'Checking connection'
    const status = t(person.connected === false || stats?.state === 'disconnected' ? 'Reconnecting' : route)
    const rtt = Number.isFinite(stats?.rttMs) ? t('{ms} ms round trip', { ms: Math.round(stats.rttMs) }) : ''
    lines.push([person.name, status, rtt].filter(Boolean).join(' · '))
  }
  lines.push(...Array.from(failures.values(), failure => t(failure.message, failure.values)))
  if (!lines.length) lines.push(t('Peer connections will appear when someone joins.'))
  const next = lines.join('\n')
  if (list.dataset.snapshot === next) return
  list.dataset.snapshot = next
  list.replaceChildren(...lines.map(line => {
    const item = document.createElement('li')
    item.textContent = line
    return item
  }))
}

function mountQualityFields() {
  for (const group of document.querySelectorAll('[data-quality]')) {
    const kind = group.dataset.quality
    for (const [key, [name, unit, values]] of Object.entries(hostSettings)) {
      let select = group.querySelector(`[data-quality-key="${key}"]`)
      if (!select) {
        const label = document.createElement('label')
        label.className = 'field'
        label.append(document.createTextNode(''))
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
      select.parentElement.firstChild.data = t(name)
      select.setAttribute('aria-label', t('{kind} {setting}', { kind: t(kind === 'camera' ? 'Camera' : 'Screen share'), setting: t(name) }))
      select.options[0].textContent = t('Auto')
      values.forEach((value, index) => { select.options[index + 1].textContent = t(unit, { value }) })
    }
  }
}

function selectSettingsTab(selected) {
  for (const tab of settingsTabs) {
    const activeTab = tab === selected
    tab.setAttribute('aria-selected', String(activeTab))
    tab.tabIndex = activeTab ? 0 : -1
    id(tab.getAttribute('aria-controls')).hidden = !activeTab
  }
  id('settings-body').scrollTop = 0
  inputPicker.show(selected === id('camera-settings-tab') ? 'camera' : selected === id('audio-settings-tab') ? 'audio' : null)
  selected.focus()
}

function openSettings(selected) {
  const data = media.getState()
  for (const field of document.querySelectorAll('[data-quality-key]')) {
    const kind = field.closest('[data-quality]').dataset.quality
    field.value = data.quality[kind]?.[field.dataset.qualityKey] || ''
  }
  showDialogue('settings-dialog')
  selectSettingsTab(selected)
}

function renderBackground({ mode, gpu, blurLevel, status, backend, error }, cameraError) {
  id('background-mode').value = mode
  id('blur-options').hidden = mode !== 'blur'
  for (const option of document.querySelectorAll('[name="blur-level"]')) option.checked = option.value === blurLevel
  id('background-gpu').checked = gpu
  id('background-gpu-options').hidden = mode === 'off'
  id('background-output-limit').hidden = mode === 'off'
  if (mode !== 'off') text(id('background-output-limit'), t('Background effects output up to {height}p at {frameRate} fps.', backgroundLimits()))
  id('background-image-options').hidden = mode !== 'replace'
  id('background-image-default').hidden = Boolean(backgroundImage)
  id('background-image-remove').hidden = !backgroundImage
  id('background-image-name').hidden = !backgroundImage
  text(id('background-image-name'), backgroundImage?.name || '')
  text(id('background-image-notice'), backgroundImageMessage ? t(backgroundImageMessage) : '')

  const message = id('background-status')
  message.dataset.state = cameraError ? 'error' : status
  id('background-retry').hidden = !cameraError && (status !== 'error' || error === 'unavailable')
  if (cameraError) text(message, t(cameraError))
  else if (status === 'loading') text(message, t('Starting background effect…'))
  else if (status === 'error') text(message, t(backgroundErrors[error] ?? backgroundErrors.processing))
  else if (status === 'active') {
    const label = backend === 'mediapipe-cpu'
      ? gpu ? 'Background effect active on the CPU.' : 'Background effect active.'
      : 'Background effect active with GPU acceleration.'
    text(message, t(label))
  } else text(message, '')
}

function applyBackground() {
  const { mode, gpu, blurLevel } = backgroundPreference
  media?.setBackground({ mode, gpu, blurLevel, image: mode === 'replace' ? backgroundImage?.blob ?? null : null })
}

function saveBackgroundImage(image, revision) {
  backgroundImageSaves = backgroundImageSaves.then(() => rememberBackgroundImage(image)).catch(() => {
    if (revision !== backgroundImageRevision) return
    backgroundImageMessage = 'This browser could not save the image for future meetings.'
    renderMedia()
  })
}

id('open-create').addEventListener('click', () => {
  openEntryStep('create', 'create-heading')
  prepareVideoEncoder()
})
id('open-join').addEventListener('click', () => openEntryStep('invite', 'invite-input'))
id('back-from-create').addEventListener('click', () => openEntryStep('home', 'open-create'))
id('back-from-invite').addEventListener('click', () => openEntryStep('home', 'open-join'))

id('invite-input').addEventListener('input', event => {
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
    const target = new URL('./', location.href)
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

function updateRoomOptions() {
  const controlled = document.querySelector('[name="room-type"][value="controlled"]').checked
  id('default-admission-field').hidden = !controlled
  const automatic = controlled && id('default-admission').value === 'automatic'
  id('automatic-admission-hint').hidden = !automatic
  if (automatic) id('default-admission').setAttribute('aria-describedby', 'automatic-admission-hint')
  else id('default-admission').removeAttribute('aria-describedby')
  id('creator-name').placeholder = t(controlled ? 'Organizer' : 'Guest')
}
id('create-form').addEventListener('change', updateRoomOptions)

id('create-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (active || closing || clearing || invite || entryStep !== 'create') return
  const button = event.submitter
  const buttons = [...event.currentTarget.querySelectorAll('button[type=submit]')]
  if (buttons.some(control => control.disabled)) return
  buttons.forEach(control => { control.disabled = true })
  setFeedback()
  try {
    const type = document.querySelector('[name="room-type"]:checked').value
    const localPage = new URL('./', location.href)
    const set = await createInvite({ title: id('meeting-name').value, mode: type, admission: id('default-admission').value }, localPage)
    if (entryStep !== 'create' || invite || active || clearing) return
    if (button?.value === 'later') { showLinks(true, set); return }
    links = set
    const startUrl = links.organizerUrl || links.guestUrl
    history.replaceState(null, '', startUrl)
    invite = readInvite(startUrl)
    id('display-name').value = id('creator-name').value
    updateEntry()
    showLinks(true)
    void enterMeeting({ justCreated: true })
  } catch {
    if (entryStep === 'create' && !invite) setFeedback('A secure invite could not be generated. Open Room to Meet over HTTPS or on localhost.')
  } finally {
    buttons.forEach(control => { control.disabled = false })
  }
})

id('join-form').addEventListener('submit', event => { event.preventDefault(); void enterMeeting() })
id('display-name').addEventListener('input', renderMedia)
id('preview-mic').addEventListener('click', event => {
  if (event.currentTarget.getAttribute('aria-disabled') !== 'true') void media.toggleMicrophone()
})
id('preview-camera').addEventListener('click', event => {
  if (event.currentTarget.getAttribute('aria-disabled') !== 'true') void media.toggleCamera()
})
id('exit-waiting').addEventListener('click', () => void goBack())
id('invite-button').addEventListener('click', () => showLinks())
id('manage-invite').addEventListener('click', () => showLinks())
id('copy-guest').addEventListener('click', () => void copyLink('guestUrl'))
id('copy-private').addEventListener('click', () => void copyLink('organizerUrl'))
id('links-dialog').addEventListener('close', () => {
  if (id('links-dialog').open) return
  displayedLinks = null
  id('guest-link').value = ''
  id('private-copy-value').value = ''
  id('private-copy-field').hidden = true
  clearGuestQr()
})
id('revise-invite').addEventListener('click', () => {
  const prior = displayedLinks?.organizerUrl && readInvite(displayedLinks.organizerUrl)
  if (!prior) return
  id('revise-name').value = prior.title === 'Meeting' ? '' : prior.title
  id('revise-admission').value = prior.admission
  text(id('revise-feedback'), '')
  id('links-dialog').close()
  showDialogue('revise-dialog')
})
id('revise-form').addEventListener('submit', async event => {
  event.preventDefault()
  const button = event.submitter
  if (button.disabled) return
  button.disabled = true
  const dialog = id('revise-dialog')
  text(id('revise-feedback'), '')
  try {
    const set = await createInvite({
      title: id('revise-name').value, mode: 'controlled', admission: id('revise-admission').value,
    }, new URL('./', location.href))
    if (!dialog.open) return
    dialog.close()
    showLinks(true, set)
  } catch {
    if (dialog.open) text(id('revise-feedback'), t('A revised invite could not be created.'))
  } finally {
    button.disabled = false
    if (dialog.open && !dialog.contains(document.activeElement)) button.focus()
  }
})

id('mic-button').addEventListener('click', async event => {
  if (event.currentTarget.getAttribute('aria-disabled') === 'true') return
  const session = active?.session
  if (await media.toggleMicrophone() && session?.state.selfMuted) await session.unmuteSelf()
})
id('camera-button').addEventListener('click', event => {
  if (event.currentTarget.getAttribute('aria-disabled') !== 'true') void media.toggleCamera()
})
id('screen-button').addEventListener('click', event => {
  if (event.currentTarget.getAttribute('aria-disabled') === 'true') return
  if (media.getState().local.screen) void media.toggleScreen()
  else showDialogue('share-dialog')
})
id('start-share').addEventListener('click', () => {
  id('share-dialog').close()
  void media.toggleScreen({ audio: id('share-audio').checked })
})
id('settings-button').addEventListener('click', () => openSettings(settingsTabs.find(tab => tab.getAttribute('aria-selected') === 'true')))
id('entry-settings').addEventListener('click', () => openSettings(settingsTabs[0]))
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
        version, timing: active?.startupTiming.read(), connections: media.getState().connections,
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
  showDialogue('clear-dialog')
})
id('clear-dialog').addEventListener('cancel', event => { if (clearing) event.preventDefault() })
id('confirm-clear').addEventListener('click', async () => {
  if (active || closing || clearing) return
  clearing = true
  for (const button of id('clear-dialog').querySelectorAll('button')) button.disabled = true
  backgroundImageRevision++
  media.releaseCapture()
  discardPreviewKeys?.()
  discardPreviewKeys = null
  if (await clearMeetingData(backgroundImageSaves)) {
    // A fragment-only navigation would leave the previous tab's in-memory data intact.
    history.replaceState({ cleared: true }, '', new URL('./', location.href))
    location.reload()
    return
  }
  clearing = false
  for (const button of id('clear-dialog').querySelectorAll('button')) button.disabled = false
  id('clear-error').hidden = false
})
for (const tab of settingsTabs) tab.addEventListener('click', () => selectSettingsTab(tab))
id('settings-tabs').addEventListener('keydown', event => {
  const index = settingsTabs.indexOf(event.target)
  if (index === -1) return
  const last = settingsTabs.length - 1
  const backwards = document.documentElement.dir === 'rtl' ? 1 : -1
  const offsets = { ArrowLeft: backwards, ArrowRight: -backwards }
  const offset = offsets[event.key]
  if (event.key !== 'Home' && event.key !== 'End' && !offset) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : (index + offset + last + 1) % (last + 1)
  selectSettingsTab(settingsTabs[next])
})
id('background-mode').addEventListener('change', event => {
  backgroundPreference.mode = event.target.value
  rememberBackgroundPreference(backgroundPreference)
  applyBackground()
})
id('blur-options').addEventListener('change', event => {
  backgroundPreference.blurLevel = event.target.value
  rememberBackgroundPreference(backgroundPreference)
  applyBackground()
})
id('background-gpu').addEventListener('change', event => {
  backgroundPreference.gpu = event.target.checked
  rememberBackgroundPreference(backgroundPreference)
  applyBackground()
})
id('background-retry').addEventListener('click', () => {
  id('background-mode').focus()
  void media.retryBackground()
})
id('background-image-choose').addEventListener('click', () => id('background-image-file').click())
id('background-image-file').addEventListener('change', async event => {
  const [file] = event.target.files
  event.target.value = ''
  if (!file) return
  const revision = ++backgroundImageRevision
  backgroundImageMessage = ''
  renderMedia()
  try {
    const image = await prepareBackgroundImage(file)
    if (revision !== backgroundImageRevision) return
    backgroundImage = image
    saveBackgroundImage(image, revision)
    applyBackground()
  } catch {
    if (revision !== backgroundImageRevision) return
    backgroundImageMessage = 'This image could not be opened. Choose a JPG, PNG, or WebP image.'
  }
  renderMedia()
})
id('background-image-remove').addEventListener('click', () => {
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
const autoPin = id('auto-pin-screen-shares')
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

for (const panel of ['chat', 'people', 'files']) {
  id(`dock-${panel}`).addEventListener('click', () => choosePanel(panel, true))
  document.querySelector(`[data-panel="${panel}"]`).addEventListener('click', () => choosePanel(panel))
}
id('close-panel').addEventListener('click', () => { const panel = view.panel; view.setPanel(null); if (panel) id(`dock-${panel}`).focus() })
id('chat-form').addEventListener('submit', sendChat)
id('chat-input').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 ||
    window.matchMedia('(pointer: coarse)').matches) return
  event.preventDefault()
  id('chat-form').requestSubmit()
})
id('file-form').addEventListener('submit', openFilePicker)
id('file-input').addEventListener('change', offerPickedFile)
id('file-input').addEventListener('cancel', () => { if (active) active.fileSelection = null })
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
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releasePushToTalk()
  else renderMedia()
})
window.addEventListener('resize', renderMedia)
document.addEventListener('playing', event => {
  if (event.target.matches?.('.media-audio, .tile:not(.tile-self) video')) active?.startupTiming.mark('mediaPlaying')
}, true)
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
    const title = displayMeetingTitle(active.invite.title)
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
if (history.state?.cleared === true && !location.hash) {
  history.replaceState(null, '', location.href)
  notify('Saved data cleared.')
}
if (location.protocol !== 'file:' && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('sw.js').catch(() => {})
}
