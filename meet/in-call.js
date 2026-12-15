import { t } from './i18n.js'
import { meetingLabel } from './invite.js'

const id = name => document.getElementById(name)
const reactions = new Map([
  ['like', ['👍', 'Thumbs up']], ['heart', ['❤️', 'Heart']], ['clap', ['👏', 'Applause']],
  ['laugh', ['😂', 'Laugh']], ['wow', ['😮', 'Surprised']], ['wave', ['👋', 'Wave']],
])
const cooldown = 1100

// Only the active, admitted room gets this action. Names come from the verified
// participant list. The packet can only choose an entry in the local palette.
export function bindReactions(run, room, getRun, display) {
  const channel = room.makeAction('meeting-react-v1')
  const recent = new Map()
  const current = () => getRun() === run && !run.exiting && run.callRoom === room && run.session.activeCall.room === room
  const allowed = peerId => current() && run.session.activeCall.canShare(peerId)
  const send = reaction => {
    if (!current() || !reactions.has(reaction)) return
    const targets = run.session.activeCall.targets()
    if (!targets.length) return
    // Reactions expire quickly. Do not retry or queue through a reconnect.
    void channel.send({ sessionId: run.session.sessionId, reaction }, { target: targets }).catch(() => {})
  }
  run.sendReaction = send
  run.callUnsubscribers.push(
    channel.onReceive(({ peerId, byteLength }) => byteLength <= 128 && allowed(peerId)),
    channel.onMessage((message, { peerId }) => {
      if (!allowed(peerId) || !reactions.has(message?.reaction) || message.sessionId !== run.session.sessionId) return
      const userId = run.session.activeCall.userIdFor(peerId)
      const now = performance.now()
      if (now - recent.get(userId) < cooldown) return
      const person = run.session.state.participants.find(item => item.userId === userId && !item.isSelf && item.connected)
      if (!person) return
      if (recent.size > 100) {
        for (const [key, time] of recent) if (now - time >= cooldown) recent.delete(key)
      }
      recent.set(userId, now)
      display(peerId, person.name, message.reaction)
    }),
    () => { if (run.sendReaction === send) run.sendReaction = null },
  )
}

export function setupInCall({ view, getRun, showDialogue, notify, onRename }) {
  const dialog = id('reactions-dialog')
  const palette = id('reaction-choices')
  const input = id('rename-input')
  const self = run => run?.session?.state.participants.find(person => person.isSelf)
  const display = (peerId, name, reaction) => {
    const [emoji, label] = reactions.get(reaction)
    view.showReaction(peerId, emoji)
    notify(`${emoji} ${t('{name} reacted with {reaction}.', { name, reaction: t(label) })}`, 2600)
  }

  id('view-gallery').addEventListener('click', () => view.setSpeakerView(false))
  id('view-speaker').addEventListener('click', () => view.setSpeakerView(true))
  id('rename-button').addEventListener('click', () => {
    const person = self(getRun())
    if (!person) return
    input.value = person.name
    input.setCustomValidity('')
    showDialogue('rename-dialog')
    input.select()
  })
  input.addEventListener('input', () => input.setCustomValidity(''))
  id('rename-form').addEventListener('submit', async event => {
    event.preventDefault()
    const run = getRun()
    if (!run || run.exiting) return
    const next = meetingLabel(input.value, 40, '')
    if (!next) {
      input.setCustomValidity(t('Enter a name.'))
      input.reportValidity()
      return
    }
    const name = await run.session.rename(next)
    if (!name || run !== getRun() || run.exiting) return
    onRename(name)
    id('rename-dialog').close()
  })
  id('rename-dialog').addEventListener('close', () => { input.value = '' })

  id('reactions-button').addEventListener('click', () => {
    if (!self(getRun())) return
    palette.replaceChildren()
    for (const [key, [emoji, label]] of reactions) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'button button-secondary'
      button.dataset.reaction = key
      button.title = t(label)
      button.setAttribute('aria-label', button.title)
      button.textContent = emoji
      palette.append(button)
    }
    showDialogue('reactions-dialog')
    palette.firstElementChild.focus()
  })
  let lastReaction = -Infinity
  palette.addEventListener('click', event => {
    const reaction = event.target.closest('button')?.dataset.reaction
    if (!reactions.has(reaction)) return
    dialog.close()
    const run = getRun()
    const person = self(run)
    if (!person || run.exiting || performance.now() - lastReaction < cooldown) return
    lastReaction = performance.now()
    display(run.session.activeCall.selfPeerId ?? person.peerId, person.name, reaction)
    run.sendReaction?.(reaction)
  })

  return { bind: (run, room) => bindReactions(run, room, getRun, display) }
}

// The name badge is also a touch and keyboard alternative to right-click.
export function setupParticipantMenu({ showDialogue, getState, getMedia, mute }) {
  const stage = id('stage')
  const dialog = id('participant-menu')
  const muteButton = id('participant-mute')
  const cameraButton = id('participant-camera')
  let target

  function participant(state) {
    if (!target || state?.phase !== 'active' || state.sessionId !== target.sessionId ||
        !target.button.isConnected || target.button.disabled) return null
    return state.participants.find(person => !person.isSelf && person.connected &&
      person.userId === target.userId && person.peerId === target.peerId)
  }

  function position() {
    if (!target || !dialog.open) return
    const { width, height } = dialog.getBoundingClientRect()
    const rect = target.button.getBoundingClientRect()
    const x = target.point?.x ?? (document.dir === 'rtl' ? rect.right - width : rect.left)
    const y = target.point?.y ?? rect.bottom + 6
    const above = (target.point?.y ?? rect.top) - height - 6
    const clamp = (n, max) => Math.max(8, Math.min(n, max - 8))
    const room = document.documentElement.clientHeight - height
    dialog.style.left = clamp(x, document.documentElement.clientWidth - width) + 'px'
    dialog.style.top = clamp(y > room - 8 && above >= 8 ? above : y, room) + 'px'
  }

  function update(state, data) {
    if (!dialog.open) return
    const person = participant(state)
    if (!person) { dialog.close(); return }
    const hidden = data.hiddenCameras.has(person.peerId)
    const signature = [document.documentElement.lang, person.name, person.muted, hidden, data.receiving.camera]
    if (target.signature?.every((part, index) => part === signature[index])) return
    target.signature = signature
    id('participant-title').textContent = person.name
    id('participant-mute-label').textContent = t(person.muted ? 'Muted' : 'Mute')
    muteButton.disabled = Boolean(person.muted)
    cameraButton.disabled = !data.receiving.camera
    cameraButton.firstElementChild.className = hidden ? 'icon icon-camera' : 'icon icon-camera-off'
    id('participant-camera-label').textContent = t(hidden ? 'Turn on incoming video' : 'Turn off incoming video')
    id('participant-camera-hint').textContent = t(data.receiving.camera
      ? 'Only their camera, only on this device' : 'Camera video is off in Settings')
    position()
  }

  function open(event) {
    const button = event.type === 'contextmenu'
      ? event.target.closest('.tile')?.querySelector('.tile-options')
      : event.target.closest('.tile-options')
    if (!button || button.disabled || dialog.open) return
    const state = getState()
    if (state?.phase !== 'active') return
    const person = state.participants.find(p => !p.isSelf && p.connected && p.peerId === button.dataset.peer)
    if (!person) return
    event.preventDefault()
    const point = event.type === 'contextmenu' && (event.clientX || event.clientY)
      ? { x: event.clientX, y: event.clientY } : null
    target = { button, point, sessionId: state.sessionId, userId: person.userId, peerId: person.peerId }
    button.setAttribute('aria-expanded', 'true')
    button.focus({ preventScroll: true })
    showDialogue(dialog.id)
    update(state, getMedia().getState())
    dialog.querySelector('button[id]:enabled')?.focus({ preventScroll: true })
  }

  stage.addEventListener('contextmenu', open)
  stage.addEventListener('click', open)
  stage.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event)
  })
  window.addEventListener('resize', position)
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const actions = Array.from(dialog.querySelectorAll('button[id]:enabled'))
    if (!actions.length) return
    event.preventDefault()
    const next = actions.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1)
    actions[(next + actions.length) % actions.length].focus()
  })
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close()
  })
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    target?.button.setAttribute('aria-expanded', 'false')
    target = null
  })
  muteButton.addEventListener('click', () => {
    const person = participant(getState())
    if (dialog.open && person && !person.muted) void mute(person.peerId)
    dialog.close()
  })
  cameraButton.addEventListener('click', () => {
    const person = participant(getState())
    const data = getMedia().getState()
    if (dialog.open && person && data.receiving.camera) {
      getMedia().setPeerCamera(person.peerId, data.hiddenCameras.has(person.peerId))
    }
    dialog.close()
  })
  return { update }
}
