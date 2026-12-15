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
    get srcObject() { return this.stream ?? null }
    set srcObject(value) { this.stream = value; writes.streams++ }
    append(...children) { this.children.push(...children) }
    insertBefore(child) { this.append(child) }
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
