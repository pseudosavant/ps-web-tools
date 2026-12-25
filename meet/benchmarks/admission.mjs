// Fixed losses and simulated deadlines with real signatures in an in-memory mesh.
import { test } from 'node:test'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createInvite } from '../invite.js'
import { page, InMemoryNetwork, InMemoryCalls, bothReady, join, until } from '../tests/session-fixture.mjs'

const implementation = process.env.MEETING_ROOT
  ? (await import(pathToFileURL(resolve(process.env.MEETING_ROOT, 'session.js')))).createSession
  : undefined
const modes = ['automatic', 'organizer', 'participants', 'open']
const manual = admission => admission === 'organizer' || admission === 'participants'

async function create(t, mode) {
  const link = await createInvite(mode === 'open' ? { mode } : { admission: mode }, page)
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  let changes = 0
  const add = (name, owner = false, delay = 1100) =>
    join(t, lobby, owner && link.organizerUrl ? link.organizerUrl : link.guestUrl, name, {
      calls, session: implementation, startupDelay: delay, onChange() { changes++ }
    })
  const host = await add('Host', true, 0)
  t.mock.timers.tick(1)
  await until(() => host.controller.activeCall.room, 'Initial host startup failed')
  const addMember = async name => {
    const guest = await add(name)
    if (manual(mode)) {
      await until(() => host.controller.state.waiting.some(p => p.peerId === guest.peerId), 'Missing request')
      await host.controller.admit(guest.peerId)
    }
    await until(() => bothReady(host, guest), 'Missing first grant')
    return guest
  }
  return { add, addMember, host, lobby, calls, changes: () => changes }
}

async function replay(t, mode, group, scenario) {
  const { add, addMember, host, lobby, calls } = await create(t, mode)
  const current = [host]
  let guest
  let other
  let ready
  const returning = group === 'return'
  const member = group === 'change' && scenario !== 'decline'
  if (returning || member) {
    guest = await addMember('Guest')
    if (returning) await guest.controller.disconnect()
    else current.push(guest)
  }
  if (scenario === 'unlock') {
    await host.controller.setLocked(true)
    await until(() => guest.controller.state.locked, 'Initial lock did not reach guest')
  } else if (scenario === 'remove') {
    other = await addMember('Other')
    current.push(other)
    await until(() => current.every(p => p.controller.activeCall.targets().length === 2), 'Missing three-way call')
  } else if (scenario === 'handoff') await host.controller.disconnect()

  if (returning || member) await sleep(25)
  let lost = 0
  lobby.drop = packet => {
    const kind = packet.message.type
    if (scenario === 'burst') {
      if (kind !== 'hello' || lost >= 2) return false
    } else if (scenario === 'remove') {
      // Exclude the target from the new call. Miss the initial replacement
      // grant and status on the retained side only.
      if (packet.source !== 'Host' || packet.target !== 'Guest' || !['admit', 'present'].includes(kind) || lost >= 2) return false
    } else if (scenario === 'lock' || scenario === 'unlock') {
      if (kind !== 'present' || lost) return false
    } else if (scenario === 'handoff') {
      if (kind !== 'owner' || lost) return false
    } else if (scenario === 'decline') {
      if (kind !== 'decline' || lost) return false
    } else if (lost || packet.source[0] + '-' + kind !== scenario) return false
    lost++
    return true
  }

  if (scenario === 'lock' || scenario === 'unlock') {
    const locked = scenario === 'lock'
    await host.controller.setLocked(locked)
    ready = () => guest.controller.state.locked === locked && bothReady(host, guest)
  } else if (scenario === 'remove') {
    await host.controller.remove(other.peerId)
    ready = () => other.controller.state.phase === 'removed' &&
      calls.credentials.get('Host').secret !== calls.credentials.get('Other').secret &&
      calls.credentials.get('Host').secret === calls.credentials.get('Guest').secret &&
      guest.controller.activeCall.targets().length === 1 && host.controller.activeCall.targets().length === 1
  } else if (scenario === 'handoff') {
    // Keep the fallback creation of a separate call outside the test window.
    other = await add('Replacement', true, 12000)
    current.push(other)
    ready = () => other.controller.state.isOrganizer && bothReady(guest, other)
  } else {
    guest = await add('Guest')
    current.push(guest)
    ready = scenario === 'decline'
      ? () => guest.controller.state.phase === 'declined' && guest.controller.activeCall.room === null
      : () => bothReady(host, guest) && guest.controller.activeCall.targets().length === 1 &&
        host.controller.activeCall.targets().length === 1
  }

  let round
  for (let n = 0; n <= 4; n++) {
    if (n) t.mock.timers.tick(2000)
    await sleep(35)
    if ((group === 'join' || scenario === 'decline') && host.controller.state.waiting.some(p => p.peerId === guest.peerId)) {
      if (scenario === 'decline') await host.controller.decline(guest.peerId)
      else await host.controller.admit(guest.peerId)
      await sleep(35)
    }
    if (ready()) { round = n; break }
  }
  await Promise.all(current.map(p => p.controller.disconnect()))
  const expected = scenario === 'ok' ? 0 : scenario === 'burst' || scenario === 'remove' ? 2 : 1
  if (lost !== expected) throw new Error([mode, group, scenario, 'Unexpected number of losses'].join(' '))
  return { mode, group, scenario, lost, round: round ?? null }
}

async function traffic(t, mode, members, pending = 0) {
  const state = await create(t, mode)
  const { add, addMember, host, lobby } = state
  const all = [host]
  for (let i = 1; i < members; i++) {
    const next = await addMember('Guest' + i)
    await until(() => all.every(p => bothReady(p, next)), 'Incomplete group')
    all.push(next)
  }
  for (let i = 1; i <= pending; i++) {
    all.push(await add('Waiting' + i))
    await until(() => host.controller.state.waiting.length === i, 'Missing request')
  }
  await sleep(40)
  const step = async intervals => {
    for (let i = 0; i < intervals; i++) {
      t.mock.timers.tick(2000)
      await sleep(20)
    }
  }
  if (pending > 1) await step(5)
  const start = lobby.history.length
  const initial = state.changes()
  if (pending) await step(15)
  const actions = pending > 1 ? lobby.history.slice(start) : lobby.history
  const data = {
    mode, members, pending, settledOnly: pending > 1, actions: actions.length,
    changes: state.changes() - (pending > 1 ? initial : 0), whileWaiting: lobby.history.length - start,
    bytes: actions.reduce((sum, packet) => sum + Buffer.byteLength(JSON.stringify(packet.message)), 0),
    grants: actions.filter(p => p.message.type === 'admit').length
  }
  await Promise.all(all.map(p => p.controller.disconnect()))
  console.log(JSON.stringify(data))
}

test('admission replay', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50000 })
  const results = []
  for (const mode of modes) {
    const cases = ['ok', 'H-hello', 'G-hello', 'H-present', 'G-present']
    if (mode !== 'open') cases.push('H-admit')
    if (mode !== 'participants') {
      for (const scenario of manual(mode) ? [...cases, 'H-lobby', 'G-lobby-name'] : cases) {
        results.push(await replay(t, mode, 'join', scenario))
      }
    }
    for (const scenario of [...cases, 'burst']) results.push(await replay(t, mode, 'return', scenario))
    if (mode !== 'open') {
      const operations = ['lock', 'unlock', 'remove', 'handoff']
      if (manual(mode)) operations.push('decline')
      for (const scenario of operations) results.push(await replay(t, mode, 'change', scenario))
    }
  }
  for (const row of results) console.log(JSON.stringify(row))
  const misses = results.filter(row => row.round === null)
  for (const group of ['join', 'return', 'change']) {
    const total = results.filter(row => row.group === group).length
    console.log(JSON.stringify({ group, total, settled: total - misses.filter(row => row.group === group).length }))
  }
  // Keep timestamp lengths stable when comparing builds with different numbers of retries.
  t.mock.timers.setTime(1_000_000)
  await traffic(t, 'automatic', 2)
  await traffic(t, 'automatic', 5)
  await traffic(t, 'organizer', 1, 1)
  await traffic(t, 'organizer', 4, 4)
  if (misses.length) throw new Error(misses.length + ' admission scenarios did not settle')
})
