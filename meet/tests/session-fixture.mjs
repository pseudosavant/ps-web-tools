import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { newToken, readInvite } from '../invite.js'
import { createSession } from '../session.js'

export const page = 'https://example.test/ps-web-tools/meet/'

export class InMemoryNetwork {
  clients = new Map()
  history = []
  drop = () => false
  delay = () => null

  room(userId, blocked = []) {
    const peerId = newToken()
    const linked = new Set()
    const handlers = new Map()
    const pending = new Map()
    const joins = new Set()
    const leaves = new Set()
    const context = { userId, peerId }
    const network = this
    const listen = (set, handler) => {
      set.add(handler)
      return () => set.delete(handler)
    }
    const record = {
      context, linked, joins, leaves, connection: {},
      receive(action, message, source) {
        if (handlers.has(action)) handlers.get(action)(message, source)
        else pending.set(action, [...(pending.get(action) ?? []), [message, source]])
      },
    }
    const existing = [...network.clients]
    network.clients.set(peerId, record)
    for (const [id, client] of existing) {
      if (blocked.includes(client.context.userId)) continue
      linked.add(id)
      client.linked.add(peerId)
      for (const notify of client.joins) notify(context)
    }
    return {
      getSelf: async () => context,
      getPeers: () => Object.fromEntries([...linked].map(id => {
        const client = network.clients.get(id)
        return [id, { ...client.context, connection: client.connection }]
      })),
      makeAction: action => ({
        async send(message, { target }) {
          const destination = network.clients.get(target)
          if (!destination || !linked.has(target)) throw new Error('Disconnected')
          const packet = { source: userId, target: destination.context.userId, message: structuredClone(message) }
          network.history.push(packet)
          const wait = network.delay(packet)
          if (wait) await wait
          if (!network.drop(packet)) queueMicrotask(() => {
            if (linked.has(target)) destination.receive(action, structuredClone(message), context)
          })
        },
        onMessage(handler) {
          handlers.set(action, handler)
          for (const args of pending.get(action) ?? []) queueMicrotask(() => handler(...args))
          pending.delete(action)
          return () => handlers.delete(action)
        },
      }),
      onPeerJoin: (handler, { replay } = {}) => {
        if (replay) for (const id of linked) handler(network.clients.get(id).context)
        return listen(joins, handler)
      },
      onPeerLeave: handler => listen(leaves, handler),
      async leave() {
        network.clients.delete(peerId)
        for (const id of linked) {
          const client = network.clients.get(id)
          client?.linked.delete(peerId)
          for (const notify of client?.leaves ?? []) notify(context)
        }
        linked.clear()
      },
    }
  }
}

export async function until(check, reason) {
  for (let i = 0; i < 150; i++) {
    const result = check()
    if (result) return result
    await sleep(10)
  }
  assert.fail(reason)
}

export async function join(t, network, link, user, { blocked = [], storage = null, startupDelay = 10, onChange, calls,
  session = createSession, rediscover } = {}) {
  const room = network.room(user, blocked)
  const notices = []
  const controller = await session(room, readInvite(link), {
    name: user, startupDelay, storage, onChange, rediscover, onNotice: notice => notices.push(notice),
    joinCall: calls && ((credential, options) => calls.join(user, credential, options)),
  })
  t.after(() => controller.leave())
  return { controller, room, notices, peerId: controller.state.selfPeerId }
}

export function bothReady(a, b) {
  return a.controller.canShare(b.peerId) && b.controller.canShare(a.peerId)
}

export class InMemoryCalls {
  calls = new Map()
  credentials = new Map()
  discovery = new Map()

  join(user, credential, { discovery }) {
    const scope = `${credential.id}:${credential.secret}`
    if (!this.calls.has(scope)) this.calls.set(scope, new InMemoryNetwork())
    this.credentials.set(user, credential)
    this.discovery.set(user, discovery)
    return this.calls.get(scope).room(user)
  }
}
