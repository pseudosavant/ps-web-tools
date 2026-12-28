import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CallView } from '../call-view.js'
import { createAudioOutput } from '../input-picker.js'

function stage(t) {
  const elements = new Map()
  const writes = { labels: 0, streams: 0, downloads: 0 }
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
    matches() { return false }
    click() { if (this.download) writes.downloads++ }
    focus() { document.activeElement = this }
    textContent = ''
    get firstElementChild() { return this.children[0] }
    get childElementCount() { return this.children.length }
    get parentNode() { return this.parent }
    get parentElement() { return this.parent }
    get hidden() { return this.attributes.has('hidden') }
    set hidden(value) { this.toggleAttribute('hidden', value) }
    get srcObject() { return this.stream ?? null }
    set srcObject(value) { this.stream = value; writes.streams++ }
    append(...children) { for (const child of children) this.insertBefore(child) }
    replaceChildren(...children) {
      for (const child of [...this.children]) child.remove()
      this.append(...children)
    }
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

function fullscreenFixture(t, kind = 'screen', extra) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { byId, writes } = stage(t)
  document.body = byId('body')
  document.documentElement = byId('html')
  document.documentElement.contains = () => true
  const call = byId('fullscreen-call')
  call.append(document.createElement('span'))
  const remote = { [kind]: { stream: {} } }
  const session = { participants: [{ peerId: 'remote', userId: 'verified-guest', name: 'Casey' }] }
  const data = { local: {}, remote: new Map([['remote', remote]]), background: {} }
  if (extra) {
    session.participants.push({ peerId: 'other', name: 'Sam' })
    data.remote.set('other', extra)
  }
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
  return { view, writes, tile, video, button, click, call, remote, render, data, session, byId }
}

for (const kind of ['screen', 'camera']) {
  test('reconnecting ' + kind + ' keeps the view but immediately drops old media', t => {
    const { view, tile, video, click, render, data, session, byId } = fullscreenFixture(t, kind)
    if (kind === 'camera') {
      byId('stage').closest = () => tile.find('tile-pin')
      byId('stage').dispatchEvent(new Event('click'))
    }
    click()
    const person = session.participants[0]
    person.connected = false
    data.remote.clear()
    render()
    assert.equal(video.srcObject, null)
    t.mock.timers.tick(60000)
    assert.equal(view.fullscreenTile, 'remote/' + kind)
    person.peerId = 'new-transport'
    person.connected = true
    render()
    t.mock.timers.tick(2500)
    const stream = {}
    data.remote.set(person.peerId, { [kind]: { stream } })
    render()
    t.mock.timers.tick(95000)
    assert.equal(video.srcObject, stream)
    assert.equal(view.fullscreenTile, person.peerId + '/' + kind)
    assert.equal(view.pinned, view.fullscreenTile)
    assert.equal(tile.find('tile-options').dataset.peer, person.peerId)
    assert.equal(tile.find('tile-pin').dataset.pin, view.pinned)
    click()
    assert.equal(view.fullscreenTile, null)
  })
}

test('a new participant with the same name cannot take over another camera view', t => {
  const { view, click, render, data, session } = fullscreenFixture(t, 'camera')
  click()
  session.participants[0] = { name: 'Casey', peerId: 'other', userId: 'new-person' }
  data.remote.set('other', { camera: { stream: {} } })
  render()
  assert.equal(view.fullscreenTile, null)
})

test('an interrupted screen returns to the gallery if video never returns', t => {
  const { view, click, render, data, session } = fullscreenFixture(t)
  click()
  session.participants[0].connected = false
  data.remote.clear()
  render()
  t.mock.timers.tick(91000)
  assert.equal(view.fullscreenTile, null)
  assert.equal(view.pinned, null)
})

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

test('a zoomed share keeps inline pan controls on WebKit and resets with a new stream', t => {
  const { view, tile, video, click, remote, render } = fullscreenFixture(t)
  let entered = 0, disconnected = 0
  video.webkitEnterFullscreen = () => { entered++ }
  Object.assign(video, { clientWidth: 640, clientHeight: 360, videoWidth: 1280, videoHeight: 720, style: {} })
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() { disconnected++ }
  }
  t.after(() => { delete globalThis.ResizeObserver })
  tile.find('share-zoom-in').dispatchEvent(new Event('click'))
  assert.match(video.style.transform, /scale\(1\.25\)/)
  t.mock.timers.tick(3250)
  assert.ok(tile.classes.has('tile-controls-idle'))
  tile.dispatchEvent(new Event('pointerdown'))
  assert.ok(!tile.classes.has('tile-controls-idle'))
  click()
  assert.equal(view.fullscreenTile, 'remote/screen')
  assert.equal(entered, 0)
  assert.ok(tile.classes.has('meeting-fullscreen-fallback'))
  assert.match(video.style.transform, /scale\(1\.25\)/)
  click()
  remote.screen.stream = {}
  render()
  assert.equal(video.style.transform, '')
  assert.equal(disconnected, 1)
  assert.equal(tile.find('share-zoom-reset').hidden, true)
  click()
  assert.equal(entered, 1)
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

test('fullscreen refreshes the visible rate and restores current gallery metrics on exit', t => {
  const extra = { camera: { stream: {}, quality: { fps: 20 } } }
  const { click, view, tile, remote, data } = fullscreenFixture(t, 'camera', extra)
  const other = tile.parent.children[1].find('tile-detail')
  view.showVideoMetrics(true)
  click()
  remote.camera.quality = { fps: 24 }
  extra.camera.quality.fps = 30
  view.renderMetrics(data)
  assert.equal(tile.find('tile-detail').textContent, '24 fps')
  assert.equal(other.textContent, '20 fps')
  click()
  assert.equal(other.textContent, '30 fps')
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
  const { click, view, tile, video, byId } = fullscreenFixture(t)
  const notices = byId('notices')
  document.body.append(notices)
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
  assert.equal(notices.parentElement, tile)
  assert.equal(tile.classes.has('meeting-fullscreen-fallback'), false)
  document.fullscreenElement = null
  document.dispatchEvent(new Event('fullscreenchange'))
  await Promise.resolve()
  assert.equal(view.fullscreenTile, null)
  assert.equal(notices.parentElement, document.body)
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

test('speaker routing covers voice and shared screen audio, preserving participant mutes and screen video', async t => {
  const { byId } = stage(t)
  document.body = byId('body')
  const person = { name: 'Guest', peerId: 'guest' }
  const session = { participants: [person] }
  const remote = { microphoneOn: true, audio: { stream: {} }, screen: { stream: {}, hasAudio: true } }
  const media = { remote: new Map([['guest', remote]]), local: {}, background: {} }
  const render = () => view.renderTiles(session, media)
  const output = createAudioOutput('', render, () => {})
  const view = new CallView({ onPin: render, getAudioOutput: () => output })
  render()
  const voice = document.body.find('media-audio')
  const screen = byId('focus-tile').firstElementChild.firstElementChild
  for (const el of [voice, screen]) el.setSinkId = async value => { el.sinkId = value }
  output.select('headset')
  assert.equal(voice.muted, true)
  assert.equal(screen.muted, true)
  await Promise.resolve()
  assert.equal(voice.muted, false)
  assert.equal(screen.muted, false)
  assert.equal(screen.sinkId, 'headset')
  assert.equal(voice.sinkId, 'headset')
  output.unavailable()
  assert.equal(voice.muted, true)
  assert.equal(screen.muted, true)
  assert.equal(screen.srcObject, remote.screen.stream)
  person.muted = true
  const resume = byId('enable-playback')
  assert.equal(resume.textContent, 'Use default speakers')
  resume.dispatchEvent(new Event('click'))
  await Promise.resolve()
  assert.equal(screen.muted, false)
  assert.equal(voice.muted, true)
  assert.equal(screen.sinkId, '')
  assert.equal(resume.hidden, true)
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

test('pinning and switching focus leave unrelated gallery tiles in place', t => {
  const { byId } = stage(t)
  const session = { participants: Array.from('abcdefgh', peerId => ({ peerId, name: peerId })) }
  const media = { remote: new Map(), local: {} }
  const redraw = () => view.renderTiles(session, media)
  const view = new CallView({ onPin: redraw })
  redraw()
  const gallery = byId('tiles')
  const focus = byId('focus-tile')
  const tiles = [...gallery.children]
  const moves = []
  for (const parent of [gallery, focus]) {
    const insert = parent.insertBefore.bind(parent)
    parent.insertBefore = (tile, before) => { moves.push(tile); insert(tile, before) }
  }
  const pin = i => {
    byId('stage').closest = () => tiles[i].find('tile-pin')
    byId('stage').dispatchEvent(new Event('click'))
  }
  pin(0)
  assert.deepEqual(moves.splice(0), [tiles[0]])
  pin(1)
  assert.deepEqual(moves.splice(0), [tiles[1], tiles[0]])
  assert.equal(focus.firstElementChild, tiles[1])
  pin(1)
  assert.deepEqual(moves, [tiles[1]])
  assert.deepEqual(gallery.children, tiles)
})

test('switching away cancels speaker changes and the returning gallery uses current levels and rates', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { byId } = stage(t)
  const session = { participants: ['a', 'b'].map(peerId => ({ name: peerId, peerId })) }
  const remote = new Map(['a', 'b'].map(id => [id, { microphoneOn: true, camera: { stream: {}, quality: { fps: 30 } } }]))
  const media = { remote, local: {}, speaking: new Set() }
  const redraw = () => view.renderTiles(session, media)
  const view = new CallView({ onPin: redraw })
  view.showVideoMetrics(true)
  view.setSpeakerView(true)
  const tile = byId('tiles').firstElementChild
  const detail = tile.find('tile-detail')
  media.speaking.add('b')
  view.renderSpeaking(media.speaking)
  assert.ok(tile.classes.has('tile-speaking'))
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(500)
  assert.equal(view.focused, 'a/camera')
  media.speaking.clear()
  remote.get('b').camera.quality.fps = 24
  view.renderSpeaking(media.speaking)
  view.renderMetrics(media)
  assert.ok(tile.classes.has('tile-speaking'))
  assert.equal(detail.textContent, '30 fps')
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  redraw()
  assert.equal(tile.classes.has('tile-speaking'), false)
  assert.equal(detail.textContent, '24 fps')
})

test('leaving the page drops any pending playback stall probe until a fresh stats sample', t => {
  const { view, video, writes } = fullscreenFixture(t, 'camera')
  const track = { enabled: true, muted: false, readyState: 'live' }
  video.srcObject.getVideoTracks = () => [track]
  let probes = 0, canceled = 0
  video.requestVideoFrameCallback = () => ++probes
  video.cancelVideoFrameCallback = id => { canceled = id }
  const connections = new Map([['remote', { cameraDecoded: 45 }]])
  view.checkPlayback(connections)
  assert.equal(probes, 1)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(canceled, 1)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  view.checkPlayback(connections)
  assert.equal(probes, 2)
  assert.equal(writes.streams, 1)
})

test('camera resize refreshes dimensions without redrawing the call or overriding measured rates', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { byId } = stage(t)
  const session = { participants: [{ peerId: 'remote', name: 'Peer' }] }
  const camera = { stream: {} }
  const media = { remote: new Map([['remote', { camera }]]), local: {} }
  let redraws = 0
  const view = new CallView({ onPin: () => { redraws++; view.renderTiles(session, media) } })
  view.showVideoMetrics(true)
  const video = byId('tiles').find('tile').firstElementChild
  const detail = byId('tiles').find('tile-detail')
  video.readyState = 4
  video.videoWidth = 640
  video.videoHeight = 360
  video.dispatchEvent(new Event('resize'))
  assert.equal(detail.textContent, '640×360')
  camera.quality = { fps: 29.8, kbps: 333 }
  view.renderMetrics(media)
  video.videoWidth = 960
  video.videoHeight = 540
  video.dispatchEvent(new Event('resize'))
  assert.equal(detail.textContent, '960×540 · 30 fps · 333 kbps')
  camera.quality.fps = 24
  view.renderMetrics(media)
  assert.equal(detail.textContent, '960×540 · 24 fps · 333 kbps')
  assert.equal(redraws, 1)
  view.showVideoMetrics(false)
  video.dispatchEvent(new Event('resize'))
  assert.equal(detail.textContent, '')
  assert.equal(redraws, 2)
})

test('local capture dimensions can rotate before peers join while outgoing RTP measurements take priority', t => {
  const { byId } = stage(t)
  const session = { participants: [{ peerId: 'self', isSelf: true, name: 'Host' }] }
  const quality = { width: 640, height: 360, fps: 30, kbps: null }
  const media = { remote: new Map(), local: { camera: {} }, localVideoQuality: { camera: { ...quality, capture: true } }, background: {} }
  const view = new CallView({ onPin: () => view.renderTiles(session, media) })
  view.showVideoMetrics(true)
  const video = byId('tiles').firstElementChild.firstElementChild
  const detail = byId('tiles').find('tile-detail')
  assert.equal(detail.textContent, '640×360 · 30 fps')
  video.videoWidth = 360
  video.videoHeight = 640
  video.dispatchEvent(new Event('resize'))
  assert.equal(detail.textContent, '360×640 · 30 fps')
  media.localVideoQuality.camera = quality
  view.renderMetrics(media)
  video.dispatchEvent(new Event('resize'))
  assert.equal(detail.textContent, '640×360 · 30 fps')
})

test('file progress refreshes changed rows while preserving the pending count and a single download', t => {
  const { byId, writes } = stage(t)
  byId('incoming-files').append(byId('file-offers'))
  byId('file-transfers').append(byId('file-list'))
  const view = new CallView({})
  const row = { id: '1', direction: 'receive', name: 'slides.pdf', size: 250, status: 'offered', bytes: 0 }
  const render = changes => view.renderFiles([{ ...Object.assign(row, changes) }])
  render()
  assert.equal(byId('dock-file-count').textContent, '1')
  assert.equal(byId('incoming-files').hidden, false)
  render({ preparing: true })
  assert.equal(byId('file-offers').find('file-detail').textContent, 'Choosing where to save')
  render({ preparing: false, status: 'transferring' })
  assert.equal(byId('incoming-files').hidden, true)
  assert.equal(byId('dock-file-count').hidden, true)
  const detail = byId('file-list').find('file-detail')
  const labels = writes.labels
  render({ bytes: 125 })
  assert.equal(detail.textContent, 'Receiving · 50%')
  assert.equal(writes.labels, labels)
  render({ status: 'completed', bytes: 250, downloadUrl: 'blob:example' })
  render()
  assert.equal(detail.textContent, 'Received. Use Download if needed.')
  render({ saved: true })
  assert.equal(detail.textContent, 'Saved to this device')
  assert.equal(writes.downloads, 1)
  view.renderFiles([])
  assert.equal(byId('file-transfers').hidden, true)
})

test('file speed, stalls and safe retry controls track the current state only', t => {
  const { byId } = stage(t)
  const list = byId('file-list')
  byId('incoming-files').append(byId('file-offers'))
  byId('file-transfers').append(list)
  const view = new CallView({})
  const row = { id: 'one', direction: 'send', name: 'large.pdf', status: 'transferring',
    size: 8 * 2 ** 20, bytes: 2 * 2 ** 20, bytesPerSecond: 2 ** 20 }
  const update = changes => view.renderFiles([{ ...Object.assign(row, changes) }])
  update()
  assert.match(list.find('file-speed').textContent, /1 MB\/s · about 6 sec/)
  update({ stalled: true })
  assert.equal(list.find('file-speed').hidden, true)
  assert.match(list.find('file-detail').textContent, /Waiting for progress/)
  update({ status: 'paused', stalled: false })
  assert.equal(list.find('file-speed').hidden, true)
  update({ status: 'failed', canRetry: true, error: 'The recipient stopped responding.' })
  assert.equal(list.find('row-actions').children[0].dataset.action, 'retry')
  assert.match(byId('file-announcement').textContent, /large.pdf.*Transfer failed/)
  update({ canRetry: false })
  assert.equal(list.find('row-actions').children[0].dataset.action, 'remove')
  view.renderFiles([])
  assert.equal(byId('file-announcement').textContent, '')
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
