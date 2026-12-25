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
    classList = {
      add: name => this.classes.add(name),
      remove: name => this.classes.delete(name),
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
    }
    isConnected = true
    closest() { return null }
    focus() { document.activeElement = this }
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

function fullscreenFixture(t, kind = 'screen') {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { byId, writes } = stage(t)
  document.body = byId('body')
  document.documentElement = byId('html')
  document.documentElement.contains = () => true
  const call = byId('fullscreen-call')
  call.append(document.createElement('span'))
  const remote = { [kind]: { stream: {} } }
  const session = { participants: [{ peerId: 'remote', name: 'Casey' }] }
  const data = { local: {}, remote: new Map([['remote', remote]]), background: {} }
  const render = () => view.renderTiles(session, data)
  const view = new CallView({ onPin: render })
  render()
  const tile = byId(kind === 'screen' ? 'focus-tile' : 'tiles').firstElementChild
  const video = tile.firstElementChild
  const button = tile.find('tile-fullscreen')
  const click = () => {
    byId('stage').closest = () => button
    byId('stage').dispatchEvent(new Event('click'))
  }
  return { view, writes, tile, video, button, click, call, remote, render }
}

test('WebKit presents a live screen from the tap even in viewport mode, then returns to that call', async t => {
  const { view, writes, tile, video, button, click, call } = fullscreenFixture(t)
  let entered = 0
  let exited = 0
  video.webkitEnterFullscreen = () => { entered++ }
  video.webkitExitFullscreen = () => { exited++ }
  call.dispatchEvent(new Event('click'))
  assert.equal(call.getAttribute('aria-pressed'), 'true')
  const before = writes.streams
  click()
  assert.equal(entered, 1)
  assert.equal(video.playsInline, true)
  assert.equal(view.fullscreenTile, 'remote/screen')
  video.dispatchEvent(new Event('webkitendfullscreen'))
  await Promise.resolve()
  assert.equal(document.activeElement, button)
  assert.equal(view.fullscreenTile, null)
  assert.equal(tile.classes.has('meeting-fullscreen-fallback'), false)
  assert.equal(call.getAttribute('aria-pressed'), 'true')
  assert.equal(exited, 0)
  assert.equal(writes.streams, before)
  click()
  click()
  assert.equal(exited, 1)
  call.dispatchEvent(new Event('click'))
  await Promise.resolve()
  assert.equal(call.getAttribute('aria-pressed'), 'false')
})

test('a recording notice returns from a system video player that cannot overlay the indicator', t => {
  const { view, video, click } = fullscreenFixture(t)
  let exits = 0
  video.webkitEnterFullscreen = () => {}
  video.webkitExitFullscreen = () => { exits++ }
  click()
  assert.equal(view.fullscreenTile, 'remote/screen')
  view.revealRecordingNotice()
  assert.equal(view.fullscreenTile, null)
  assert.equal(exits, 1)
})

test('WebKit camera presentation ends on native dismissal or lost media and detaches its listeners', async t => {
  const { click, video, view, remote, render, tile } = fullscreenFixture(t, 'camera')
  const modes = []
  video.webkitSetPresentationMode = mode => { modes.push(mode); video.webkitPresentationMode = mode }
  click()
  assert.equal(view.fullscreenTile, 'remote/camera')
  video.webkitPresentationMode = 'inline'
  video.dispatchEvent(new Event('webkitpresentationmodechanged'))
  assert.equal(view.fullscreenTile, null)
  click()
  remote.camera = null
  render()
  await Promise.resolve()
  assert.deepEqual(modes, ['fullscreen', 'fullscreen', 'inline'])
  assert.equal(view.fullscreenTile, null)
  assert.equal(video.srcObject, null)
  assert.equal(tile.classes.has('meeting-fullscreen-fallback'), false)
  tile.dispatchEvent(new Event('pointermove'))
  t.mock.timers.tick(5000)
  assert.equal(tile.classes.has('tile-controls-idle'), false)
})

test('declined WebKit fullscreen leaves an escapable viewport with controls on demand', async t => {
  const { click, video, view, tile } = fullscreenFixture(t)
  video.webkitEnterFullscreen = () => { throw new Error('Fullscreen unavailable') }
  click()
  assert.equal(view.fullscreenTile, 'remote/screen')
  assert.equal(tile.classes.has('meeting-fullscreen-fallback'), true)
  t.mock.timers.tick(4000)
  assert.equal(tile.classes.has('tile-controls-idle'), true)
  tile.dispatchEvent(new Event('pointerdown'))
  assert.equal(tile.classes.has('tile-controls-idle'), false)
  click()
  await Promise.resolve()
  assert.equal(view.fullscreenTile, null)
})

test('native element fullscreen handles system exits without opening a separate player', async t => {
  const { click, view, tile, video } = fullscreenFixture(t)
  let options
  let playerCalls = 0
  document.fullscreenEnabled = true
  tile.requestFullscreen = async value => { options = value; document.fullscreenElement = tile }
  video.webkitEnterFullscreen = () => { playerCalls++ }
  click()
  await Promise.resolve()
  assert.deepEqual(options, { navigationUI: 'hide' })
  assert.equal(playerCalls, 0)
  assert.equal(view.fullscreenTile, 'remote/screen')
  assert.equal(tile.classes.has('meeting-fullscreen-fallback'), false)
  document.fullscreenElement = null
  document.dispatchEvent(new Event('fullscreenchange'))
  await Promise.resolve()
  assert.equal(view.fullscreenTile, null)
})

test('older iPad reports fullscreen via prefixed events after the request returns', async t => {
  const { call } = fullscreenFixture(t)
  let requested = false
  document.webkitFullscreenEnabled = true
  document.documentElement.webkitRequestFullscreen = () => { requested = true }
  call.dispatchEvent(new Event('click'))
  assert.equal(requested, true)
  document.webkitFullscreenElement = document.documentElement
  document.dispatchEvent(new Event('webkitfullscreenchange'))
  assert.equal(document.documentElement.classes.has('meeting-fullscreen-fallback'), false)
  document.webkitFullscreenElement = null
  document.dispatchEvent(new Event('webkitfullscreenchange'))
  await Promise.resolve()
  assert.equal(call.getAttribute('aria-pressed'), 'false')
})

test('speaker and quality updates preserve streams, controls, pinning and mute indicators', async t => {
  const { byId, writes } = stage(t)
  const guest = { name: 'Guest', peerId: 'guest' }
  const session = { selfPeerId: 'host', participants: [{ name: 'Host', peerId: 'host' }, guest] }
  const remote = { microphoneOn: true, camera: { stream: {} }, screen: { stream: {} } }
  const media = { remote: new Map([['guest', remote]]), local: {}, background: {}, hiddenCameras: new Set() }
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
  const data = { local: {}, remote, speaking: new Set(), background: {}, hiddenCameras: new Set() }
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
  const media = { local: {}, remote: new Map(), background: {}, hiddenCameras: new Set() }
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

test('a slow remote encoder keeps its avatar until video frames are actually available', t => {
  const { tile, video, render, remote, writes } = fullscreenFixture(t, 'camera')
  const avatar = tile.find('avatar'), detail = tile.find('tile-detail')
  const streams = writes.streams
  assert.equal(avatar.hidden, false)
  t.mock.timers.tick(749)
  assert.equal(detail.hidden, true)
  t.mock.timers.tick(1)
  assert.equal(detail.textContent, 'Waiting for video\u2026')
  video.readyState = 1
  video.videoWidth = 1280
  video.dispatchEvent(new Event('loadeddata'))
  assert.equal(avatar.hidden, false)
  video.readyState = 2
  video.dispatchEvent(new Event('playing'))
  assert.equal(avatar.hidden, true)
  assert.equal(detail.hidden, true)
  render()
  t.mock.timers.tick(2000)
  assert.equal(avatar.hidden, true)
  assert.equal(detail.hidden, true)
  assert.equal(writes.streams, streams)
  remote.camera.stream = {}
  render()
  assert.equal(avatar.hidden, false)
  remote.camera = null
  render()
  t.mock.timers.tick(1000)
  assert.equal(detail.hidden, true)
  assert.equal(avatar.hidden, false)
})

test('quick screen shares hide the avatar without flashing a waiting label', t => {
  const { tile, video } = fullscreenFixture(t, 'screen')
  video.readyState = 4
  video.videoWidth = 1920
  video.dispatchEvent(new Event('loadeddata'))
  t.mock.timers.tick(1000)
  assert.equal(tile.find('avatar').hidden, true)
  assert.equal(tile.find('tile-detail').hidden, true)
})
