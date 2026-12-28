// Run the former per-participant lookup and new batch on the very same
// approved synthetic session. Count both lobby and call reads. This isolates
// the UI work, without depending on GPU or network performance.
import assert from 'node:assert/strict'
import { createInvite } from '../invite.js'
import { page, InMemoryNetwork, InMemoryCalls, join, until } from '../tests/session-fixture.mjs'

const median = values => values.sort((a, b) => a - b)[values.length >> 1]
for (const size of [2, 4, 6, 8]) {
  const after = []
  const t = { after: f => after.push(f) }
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  try {
    const link = await createInvite({}, page)
    const host = await join(t, lobby, link.organizerUrl, 'Host', { calls, startupDelay: 0 })
    const active = host.controller.activeCall
    await until(() => active.room, 'Host failed to start')
    for (let i = 1; i < size; i++) {
      await join(t, lobby, link.guestUrl, 'Guest' + i, { calls })
      await until(() => active.targets().length === i, 'Join failed')
    }
    let reads = 0
    for (const room of [active.room, host.room]) {
      const get = room.getPeers
      room.getPeers = () => { reads++; return get() }
    }
    const ids = active.targets()
    const expected = ids.map(id => [id, active.userIdFor(id)])
    assert.deepEqual([...active.displayPeers()], expected)
    const batch = () => active.displayPeers()
    const previous = () => new Map(ids.map(id => [id, active.userIdFor(id)]))
    // Include actual rendering callers' different result costs. Speaking
    // checks only need the boolean. Name lookups used peerIdFor individually.
    function run(f) {
      reads = 0
      let total = 0
      const start = performance.now()
      for (let n = 0; n < 1000; n++) total += f()
      const elapsed = performance.now() - start
      assert.equal(total, ids.length * 1000)
      return { ms: +elapsed.toFixed(2), reads: reads / 1000 }
    }
    const tasks = [
      ['speakers', () => ids.filter(id => active.canShare(id)).length, () => {
        const map = batch()
        return ids.filter(id => map.has(id)).length
      }],
      ['roster', () => expected.filter(([, user]) => active.peerIdFor(user)).length, () => {
        const users = new Map()
        for (const [id, user] of batch()) if (!users.has(user)) users.set(user, id)
        return expected.filter(([, user]) => users.has(user)).length
      }]
    ]
    assert.deepEqual(previous(), batch())
    for (const [name, before, after] of tasks) {
      const paired = []
      for (let n = 0; n < 8; n++) {
        const row = n % 2 ? [run(before), run(after)] : [run(after), run(before)].reverse()
        if (n) paired.push(row)
      }
      const result = [0, 1].map(index => ({
        reads: paired[0][index].reads, ms: median(paired.map(r => r[index].ms))
      }))
      console.log(JSON.stringify({ name, size, perPeer: result[0], batch: result[1] }))
    }
  } finally {
    for (const close of after.reverse()) await close()
  }
}
