import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CallView } from '../call-view.js'

function stage(t) {
  const elements = new Map()
  const writes = { labels: 0, streams: 0 }
  class Element extends EventTarget {
    children = []
    dataset = {}
    attributes = new Map()
    classes = new Set()
    classList = { toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name) }
    textContent = ''
    get firstElementChild() { return this.children[0] }
    get hidden() { return this.attributes.has('hidden') }
    set hidden(value) { this.toggleAttribute('hidden', value) }
    get srcObject() { return this.stream ?? null }
    set srcObject(value) { this.stream = value; writes.streams++ }
    append(...children) { for (const child of children) this.insertBefore(child) }
    remove() {
      if (!this.parent) return
      const siblings = this.parent.children
      siblings.splice(siblings.indexOf(this), 1)
      this.parent = null
    }
    insertBefore(child, sibling) {
      child.remove()
      this.children.splice(sibling ? this.children.indexOf(sibling) : this.children.length, 0, child)
      child.parent = this
    }
    contains() { return false }
    find(name) {
      if (this.className?.split(' ').includes(name)) return this
      for (const child of this.children) {
        const match = child.find(name)
        if (match) return match
      }
    }
    getAttribute(name) { return this.attributes.get(name) }
    setAttribute(name, value) {
      this.attributes.set(name, value)
      if (name.startsWith('aria-')) writes.labels++
    }
    toggleAttribute(name, enabled) {
      if (enabled) this.attributes.set(name, '')
      else this.attributes.delete(name)
    }
    async play() {}
  }
  const byId = id => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)
  }
  globalThis.window = new EventTarget()
  globalThis.document = Object.assign(new EventTarget(), { getElementById: byId, createElement: () => new Element() })
  globalThis.requestAnimationFrame = () => 1
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
    delete globalThis.requestAnimationFrame
  })
  return { byId, writes }
}

test('speaker and quality updates preserve streams, controls, pinning and mute indicators', async t => {
  const { byId, writes } = stage(t)
  const guest = { name: 'Guest', peerId: 'guest' }
  const session = { selfPeerId: 'host', participants: [{ name: 'Host', peerId: 'host' }, guest] }
  const remote = { microphoneOn: true, camera: { stream: {} }, screen: { stream: {} } }
  const media = { remote: new Map([['guest', remote]]), local: {}, background: {}, outputMuted: new Set() }
  const render = () => view.renderTiles(session, media)
  const view = new CallView({ onPin: render })
  view.showVideoMetrics(true)
  await Promise.resolve()
  const [host, camera] = byId('tiles').children
  const share = byId('focus-tile').firstElementChild
  const before = { ...writes }
  render()
  assert.deepEqual(writes, before)

  const speaking = new Set(['host', 'guest'])
  view.renderSpeaking(speaking)
  assert.equal(camera.classes.has('tile-speaking'), true)
  assert.equal(host.classes.has('tile-speaking'), false)
  assert.equal(share.classes.has('tile-speaking'), false)
  remote.camera.quality = { fps: 24 }
  remote.screen.quality = { fps: 9 }
  view.renderMetrics(media)
  const detail = tile => tile.find('tile-detail').textContent
  assert.equal(detail(camera), '24 fps')
  assert.equal(detail(share), '9 fps')
  assert.equal(view.pinned, 'guest/screen')
  assert.deepEqual(writes, before)

  remote.handRaised = true
  render()
  assert.equal(camera.find('tile-hand').hidden, false)
  assert.equal(host.find('tile-hand').hidden, true)
  assert.equal(writes.streams, before.streams)
  remote.handRaised = false
  render()
  assert.equal(camera.find('tile-hand').hidden, true)

  guest.muted = true
  guest.name = 'Ada'
  view.showVideoMetrics(false)
  view.renderSpeaking(speaking)
  view.renderMetrics(media)
  assert.equal(detail(camera), '')
  assert.equal(detail(share), '')
  assert.equal(camera.classes.has('tile-speaking'), false)
  assert.equal(camera.find('tile-mic-status').hidden, false)
  assert.equal(camera.find('tile-pin').title, 'Pin Ada')
})

test('speaker view is opt-in, resists short interruptions and yields to screen sharing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { byId, writes } = stage(t)
  const session = { participants: [
    { name: 'Host', isSelf: true, peerId: 'a' }, { name: 'Bob', peerId: 'b' }, { name: 'Cara', peerId: 'c' },
  ] }
  const camera = () => ({ microphoneOn: true, camera: { stream: {} } })
  const remote = new Map([['b', camera()], ['c', camera()]])
  const data = { local: {}, remote, speaking: new Set(), background: {}, outputMuted: new Set() }
  const render = () => view.renderTiles(session, data)
  const view = new CallView({ onPin: render })
  render()
  const count = writes.streams
  data.speaking.add('c')
  view.renderSpeaking(data.speaking)
  t.mock.timers.tick(1000)
  assert.equal(view.focused, null)
  data.speaking.clear()
  view.setSpeakerView(true)
  assert.equal(view.focused, 'b/camera')
  assert.equal(view.pinned, null)
  data.speaking.add('c')
  view.renderSpeaking(data.speaking)
  t.mock.timers.tick(200)
  data.speaking.clear()
  view.renderSpeaking(data.speaking)
  t.mock.timers.tick(1000)
  assert.equal(view.focused, 'b/camera')
  data.speaking.add('c')
  view.renderSpeaking(data.speaking)
  t.mock.timers.tick(500)
  assert.equal(view.focused, 'c/camera')
  assert.equal(writes.streams, count)
  assert.equal(byId('tiles').children.length, 2)
  assert.equal(byId('focus-tile').children.length, 1)
  assert.equal(byId('focus-tile').find('tile-display-name').textContent, 'Cara')
  remote.get('b').screen = { stream: {} }
  render()
  t.mock.timers.tick(4000)
  assert.equal(view.focused, 'b/screen')
  remote.get('b').screen = null
  render()
  t.mock.timers.tick(1000)
  assert.equal(view.focused, 'c/camera')
  view.setSpeakerView(false)
  assert.equal(view.focused, null)
  assert.equal(byId('tiles').children.length, 3)
})

test('reconnect notices follow the admitted user across peer changes without announcing brief rekeys', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { byId } = stage(t)
  const peer = { name: 'Bob', userId: 'bob', peerId: 'b', connected: false }
  const session = { participants: [peer] }
  const media = { local: {}, remote: new Map(), background: {}, outputMuted: new Set() }
  const notices = []
  const render = connections => {
    view.renderTiles(session, media)
    view.renderNetwork(connections, note => notices.push(note))
  }
  const view = new CallView({ onPin: render })
  render()
  assert.equal(byId('tiles').find('tile-detail').textContent, 'Connecting…')
  assert.equal(view.reconnecting, false)
  peer.connected = true
  render()
  const interrupted = new Map([['b', { iceState: 'disconnected' }]])
  render(interrupted)
  assert.equal(byId('tiles').find('tile-detail').textContent, 'Reconnecting')
  assert.equal(view.reconnecting, true)
  t.mock.timers.tick(500)
  render()
  t.mock.timers.tick(2000)
  assert.deepEqual(notices, [])
  peer.connected = false
  render()
  t.mock.timers.tick(2000)
  peer.peerId = 'new-connection'
  peer.connected = true
  render()
  assert.deepEqual(notices, ['Bob is reconnecting.', 'Bob reconnected.'])
  assert.equal(view.reconnecting, false)
  assert.equal(byId('tiles').find('tile-detail').hidden, true)
  view.showReaction(peer.peerId, '👏')
  assert.equal(byId('tiles').find('tile-reaction').textContent, '👏')
  t.mock.timers.tick(3000)
  assert.equal(byId('tiles').find('tile-reaction'), undefined)
})
