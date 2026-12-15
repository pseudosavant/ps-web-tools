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
    id('reaction-hand-label').textContent = id('hand-label').textContent
    id('reaction-hand').setAttribute('aria-pressed', id('hand-button').getAttribute('aria-pressed'))
    showDialogue('reactions-dialog')
    palette.firstElementChild.focus()
  })
  id('reaction-hand').addEventListener('click', () => {
    dialog.close()
    id('hand-button').click()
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
