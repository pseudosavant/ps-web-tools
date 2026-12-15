import assert from 'node:assert/strict'
import test from 'node:test'
import { setupFileOffers } from '../file-offers.js'

function setup() {
  const doc = new EventTarget()
  const form = new EventTarget()
  const input = Object.assign(new EventTarget(), { click() {} })
  const select = { value: 'everyone' }
  const drop = Object.assign(new EventTarget(), {
    contains(node) { return node === this },
    toggleAttribute(name, enabled) { this.highlight = enabled },
    removeAttribute() { this.highlight = false },
  })
  const elements = { 'file-form': form, 'file-input': input, 'file-recipient': select, 'file-drop': drop }
  doc.getElementById = id => elements[id]
  const peers = { a: { userId: 'one', connection: {} }, b: { userId: 'two', connection: {} } }
  const offers = []
  const notices = []
  const run = {
    session: { phase: 'active', sessionId: 'current', activeCall: { targets: () => Object.keys(peers) } },
    callRoom: { getPeers: () => peers },
    transfers: { offerFiles: (files, targets) => [offers.push({ files, targets })] },
  }
  const controls = setupFileOffers({
    doc, getRun: () => run, callState: session => session,
    connectedFileRecipients: (_, allowed) => [...allowed].map(peerId => ({ peerId, userId: peers[peerId].userId })),
    notify: message => notices.push(message),
  })
  const files = [new File(['one'], '1.txt'), new File(['two'], '2.txt')]
  const open = () => form.dispatchEvent(new Event('submit', { cancelable: true }))
  const pick = () => {
    input.files = files
    input.dispatchEvent(new Event('change'))
  }
  function drag(type, overrides, target = drop) {
    const event = new Event(type, { cancelable: true })
    Object.defineProperty(event, 'target', { value: target })
    event.dataTransfer = { types: ['Files'], files, items: [], ...overrides }
    doc.dispatchEvent(event)
    return event
  }
  return { run, peers, select, open, pick, drag, input, drop, files, offers, notices, controls }
}

test('selecting multiple files uses exactly the selected audience, even after a canceled picker', () => {
  const { open, input, pick, select, peers, files, offers } = setup()
  open()
  input.dispatchEvent(new Event('cancel'))
  pick()
  assert.deepEqual(offers, [])
  open()
  pick()
  select.value = 'a'
  open()
  delete peers.b
  pick()
  assert.deepEqual(offers, [{ files, targets: ['a', 'b'] }, { files, targets: ['a'] }])
  assert.equal(input.value, '')
})

test('an audience, identity, connection, room or meeting change cancels the entire selection', () => {
  for (const change of [
    ({ peers }) => { peers.c = { userId: 'three', connection: {} } },
    ({ peers }) => { delete peers.a },
    ({ peers }) => { peers.b.userId = 'three' },
    ({ peers }) => { peers.b.connection = {} },
    ({ select }) => { select.value = 'a' },
    ({ run }) => { run.callRoom = { ...run.callRoom } },
    ({ run }) => { run.session.sessionId = 'next' },
  ]) {
    const app = setup()
    app.open()
    change(app)
    app.pick()
    assert.deepEqual(app.offers, [])
    assert.match(app.notices[0], /audience changed/)
  }
})

test('file drops protect the meeting from navigation and reject folders and changed recipients', () => {
  const { drag, drop, select, offers, notices, files } = setup()
  assert.equal(drag('drop', { types: ['text/plain'] }).defaultPrevented, false)
  assert.equal(drag('drop', {}, {}).defaultPrevented, true)
  assert.equal(drag('dragover').dataTransfer.dropEffect, 'copy')
  assert.equal(drop.highlight, true)
  select.value = 'a'
  drag('drop')
  assert.equal(drop.highlight, false)
  assert.match(notices[0], /audience changed/)
  drag('dragenter')
  drag('drop', { items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }] })
  assert.match(notices[1], /folders/)
  assert.deepEqual(offers, [])
  drag('dragover')
  drag('drop')
  assert.deepEqual(offers, [{ files, targets: ['a'] }])
})

test('call teardown forgets the current picker and drag', () => {
  const { run, open, pick, drag, drop, controls, offers } = setup()
  open()
  drag('dragenter')
  controls.reset(run)
  assert.equal(drop.highlight, false)
  pick()
  drag('drop')
  assert.deepEqual(offers, [])
})
