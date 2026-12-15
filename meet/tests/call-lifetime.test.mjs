import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { createCallLifetime, elapsedTime } from '../call-lifetime.js'

test('elapsed time counts full seconds and does not wrap at 24 hours', () => {
  assert.equal(elapsedTime(-100), '00:00')
  assert.equal(elapsedTime(59_999), '00:59')
  assert.equal(elapsedTime(3_600_000), '01:00:00')
  assert.equal(elapsedTime(90_122_000), '25:02:02')
})

function lifetime(t, wakeLock) {
  const timer = {}
  const keepAwake = Object.assign(new EventTarget(), { checked: true, parentElement: {} })
  globalThis.document = Object.assign(new EventTarget(), { hidden: false })
  const setSession = createCallLifetime({ timer, keepAwake, wakeLock })
  t.after(() => {
    setSession(null)
    delete globalThis.document
  })
  return {
    timer, keepAwake, setSession,
    toggle(enabled) {
      keepAwake.checked = enabled
      keepAwake.dispatchEvent(new Event('change'))
    },
    background(hidden) {
      document.hidden = hidden
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

test('only an active foreground session holds a screen lock and an opt-out always releases it', async t => {
  let held = 0
  let requests = 0
  const { timer, setSession, toggle, background } = lifetime(t, { async request(type) {
    assert.equal(type, 'screen')
    held++
    requests++
    const lock = new EventTarget()
    lock.release = async () => {
      held--
      lock.dispatchEvent(new Event('release'))
    }
    return lock
  } })
  assert.equal(requests, 0)
  setSession('one')
  setSession('one')
  await flush()
  assert.equal(timer.textContent, '00:00')
  assert.equal(requests, 1)
  assert.equal(held, 1)
  background(true)
  assert.equal(held, 0)
  background(false)
  await flush()
  assert.equal(held, 1)
  toggle(false)
  assert.equal(held, 0)
  background(true)
  background(false)
  assert.equal(requests, 2)
  toggle(true)
  await flush()
  assert.equal(held, 1)
  setSession(null)
  assert.equal(held, 0)
  assert.equal(timer.textContent, '')
})

test('a wake lock granted after leaving is released immediately', async t => {
  const pending = Promise.withResolvers()
  let released = 0
  const { setSession } = lifetime(t, { request: () => pending.promise })
  setSession('one')
  setSession(null)
  pending.resolve({ async release() { released++ } })
  await flush()
  assert.equal(released, 1)
})

test('returning to a tab during a late grant release still acquires a new lock', async t => {
  const pending = Promise.withResolvers()
  const releasing = Promise.withResolvers()
  let requests = 0
  const { setSession, background } = lifetime(t, {
    request: async () => ++requests === 1 ? pending.promise : Object.assign(new EventTarget(), { async release() {} })
  })
  setSession('one')
  background(true)
  pending.resolve({ release: () => releasing.promise })
  await flush()
  background(false)
  await flush()
  assert.equal(requests, 2)
  releasing.resolve()
})

test('missing or denied wake locks never prevent the call timer from starting', async t => {
  const absent = lifetime(t, null)
  assert.equal(absent.keepAwake.parentElement.hidden, true)
  absent.setSession('one')
  assert.equal(absent.timer.textContent, '00:00')
  absent.setSession(null)
  const denied = lifetime(t, { async request() { throw new Error('Denied') } })
  denied.setSession('two')
  await flush()
  assert.equal(denied.timer.textContent, '00:00')
})
