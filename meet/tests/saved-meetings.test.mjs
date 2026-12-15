import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInvite, inviteLinks, newToken, readInvite } from '../invite.js'
import { openFromGuestLink, openMeeting, sealMeeting, sortMeetings } from '../saved-meetings.js'

const page = 'https://example.test/ps-web-tools/meet/'
const now = Date.UTC(2027, 1, 20, 12)
const schedule = { start: now + 60_000, minutes: 30 }

test('encrypted records round-trip start and guest links across a browser storage clone', async () => {
  for (const mode of ['controlled', 'open']) {
    const links = await createInvite({ title: '🎻 Rehearsal', mode, admission: 'participants' }, page)
    const invite = readInvite(links.organizerUrl ?? links.guestUrl)
    const sealed = await sealMeeting(links, { ...schedule, other: 'irrelevant' }, page, now)
    const clone = structuredClone(sealed)
    assert.equal(clone.key.extractable, false)
    await assert.rejects(crypto.subtle.exportKey('raw', clone.key))
    const raw = JSON.stringify(clone) + new TextDecoder().decode(clone.ciphertext)
    for (const value of [invite.title, invite.secret, invite.roomId, invite.organizerPrivateKey, '#meeting=', String(now)]) {
      if (value) assert.equal(raw.includes(value), false)
    }
    const opened = await openMeeting(clone, page)
    assert.deepEqual(opened, { id: sealed.id, links, invite, saved: now, schedule })
    assert.equal(readInvite(opened.links.guestUrl).isOrganizer, false)
    const moved = await openMeeting(clone, 'https://example.test/meet/?old=1#unrelated')
    assert.equal(moved.links.guestUrl, links.guestUrl.replace('/ps-web-tools/', '/'))
    assert.deepEqual(moved.invite, invite)
  }
})

test('only matching canonical pairs can be saved for organizer-controlled meetings', async () => {
  const links = await createInvite({}, page)
  const other = await createInvite({}, page)
  await assert.rejects(sealMeeting({ ...links, organizerUrl: null }, null, page))
  await assert.rejects(sealMeeting({ ...links, guestUrl: other.guestUrl }, null, page))
  await assert.rejects(sealMeeting({ ...links, organizerUrl: links.organizerUrl.replace('#', '?redirect=1#') }, null, page))
  await assert.rejects(sealMeeting(links, null, 'https://other.example/'))
  const forged = inviteLinks({ ...readInvite(links.organizerUrl), organizerPrivateKey: newToken(32) }, page)
  await assert.rejects(sealMeeting(forged, null, page))
})

test('records reject tampering, swapped keys and invalid lengths', async () => {
  const links = await createInvite({}, page)
  const a = await sealMeeting(links, null, page)
  const b = await sealMeeting(links, null, page)
  assert.equal(a.id, b.id)
  assert.notDeepEqual(a.iv, b.iv)
  assert.notDeepEqual(a.ciphertext, b.ciphertext)
  const tampered = a.ciphertext.slice()
  new Uint8Array(tampered)[0] ^= 1
  for (const change of [
    { id: newToken(32) }, { key: b.key }, { key: null }, { iv: b.iv }, { iv: new Uint8Array(11) },
    { ciphertext: tampered }, { ciphertext: new ArrayBuffer(2049) },
  ]) await assert.rejects(openMeeting({ ...a, ...change }, page))
})

test('recovering organizer controls from a calendar requires the exact saved guest link', async () => {
  const links = await createInvite({ title: 'Team' }, page)
  const row = await sealMeeting(links, schedule, page)
  const guest = readInvite(links.guestUrl)
  assert.deepEqual(await openFromGuestLink(row, links.guestUrl, page), links)
  assert.equal(await openFromGuestLink(null, links.guestUrl, page), null)
  for (const url of [
    links.organizerUrl, links.guestUrl.replace('#', '?redirect=1#'), links.guestUrl.replace('example.test', 'elsewhere.test'),
    inviteLinks({ ...guest, title: 'Renamed' }, page).guestUrl,
    inviteLinks({ ...guest, admission: 'participants' }, page).guestUrl,
    inviteLinks({ ...guest, secret: newToken(32) }, page).guestUrl,
  ]) assert.equal(await openFromGuestLink(row, url, page), null)
  const open = await createInvite({ mode: 'open' }, page)
  assert.equal(await openFromGuestLink(await sealMeeting(open, schedule, page), open.guestUrl, page), null)
})

test('malformed schedules are discarded and invalid saved timestamps are rejected', async () => {
  const links = await createInvite({}, page)
  const row = await sealMeeting(links, { ...schedule, minutes: -1 }, page)
  assert.equal((await openMeeting(row, page)).schedule, null)
  const invalid = await sealMeeting(links, null, page, Infinity)
  await assert.rejects(openMeeting(invalid, page))
})

test('ongoing and upcoming calls come first, then recently saved meetings', () => {
  const rows = [
    { saved: 3, schedule: null },
    { saved: 4, schedule: { start: now - 60_000, minutes: 1 } },
    { saved: 2, schedule: { start: now + 120_000, minutes: 1 } },
    { saved: 1, schedule },
    { saved: 0, schedule: { start: now - 60_000, minutes: 2 } },
  ]
  assert.deepEqual(sortMeetings(rows, now).map(row => row.saved), [0, 1, 2, 4, 3])
})
