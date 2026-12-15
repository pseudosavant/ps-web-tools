import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendarText, calendarUrl, defaultSchedule, localSchedule, normalizeSchedule } from '../calendar.js'
import { createInvite } from '../invite.js'

const page = 'https://example.test/ps-web-tools/meet/'
const schedule = { start: Date.UTC(2027, 0, 31, 23, 45), minutes: 45 }
const title = 'Design + music & art, #1'
const unfold = text => text.replaceAll('\r\n ', '')

test('saved schedules keep only whole minutes and an instant representable in calendar files', () => {
  assert.deepEqual(normalizeSchedule({ ...schedule, title, organizerUrl: 'private' }), schedule)
  assert.equal(normalizeSchedule({ ...schedule, minutes: 1440 }).minutes, 1440)
  for (const start of [null, -60000, NaN, '2027', schedule.start + 1, Date.UTC(9999, 11, 31, 23, 45)]) {
    assert.equal(normalizeSchedule({ start, minutes: 15 }), null)
  }
  for (const minutes of [0, -1, 1.5, '60', Infinity, 1441]) {
    assert.equal(normalizeSchedule({ ...schedule, minutes }), null)
  }
  assert.equal(normalizeSchedule(null), null)
})

test('local inputs reject invalid dates and DST gaps, and keep a saved repeated hour', t => {
  const previous = process.env.TZ
  t.after(() => {
    if (previous == null) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'America/Los_Angeles'
  assert.equal(localSchedule('2027-02-29', '09:00', 30), null)
  assert.equal(localSchedule('2027-03-14', '02:30', 30), null)
  assert.equal(localSchedule('2027-03-14', '24:00', 30), null)
  assert.equal(localSchedule('2027-03-14', '01:30Z', 30), null)
  assert.deepEqual(localSchedule('2027-03-14', '03:30', 60), { start: Date.UTC(2027, 2, 14, 10, 30), minutes: 60 })
  const saved = { start: Date.UTC(2027, 10, 7, 9, 30), minutes: 30 }
  assert.deepEqual(defaultSchedule(Date.UTC(2027, 10, 7, 9, 12, 34)), saved)
  assert.deepEqual(localSchedule('2027-11-07', '01:30', 30, saved), saved)
  assert.deepEqual(localSchedule('2027-11-07', '01:30', 45, saved), { ...saved, minutes: 45 })
})

test('calendar files fold UTF-8 cleanly, escape text and put only the guest link in event fields', async () => {
  const unicode = 'A, B; C\\D ' + '🟢春'.repeat(23)
  const { guestUrl, organizerUrl } = await createInvite({ title: unicode }, page)
  const text = calendarText(guestUrl, schedule, organizerUrl)
  assert.ok(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:'))
  assert.ok(text.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n'))
  assert.doesNotMatch(text, /(?<!\r)\n|\r(?!\n)|ORGANIZER|ATTENDEE|\uFFFD/)
  for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75)
  const fields = unfold(text).split('\r\n')
  assert.ok(fields.includes('SUMMARY:A\\, B\\; C\\\\D ' + '🟢春'.repeat(23)))
  assert.ok(fields.includes('URL:' + guestUrl))
  assert.ok(fields.includes('DESCRIPTION:' + guestUrl))
  assert.ok(fields.includes('DTSTART:20270131T234500Z'))
  assert.ok(fields.includes('DTEND:20270201T003000Z'))
  assert.ok(fields.some(line => /^DTSTAMP:\d{8}T\d{6}Z$/.test(line)))
  assert.ok(!unfold(text).includes(organizerUrl))
  const uid = fields.find(line => line.startsWith('UID:'))
  assert.ok(uid)
  assert.ok(unfold(calendarText(guestUrl, schedule, page)).includes(uid))
  assert.ok(!unfold(calendarText(guestUrl, { ...schedule, start: schedule.start + 60000 }, page)).includes(uid))
})

test('web calendars encode the entire guest URL in the event body and use UTC times', async () => {
  const { guestUrl, organizerUrl } = await createInvite({ title }, page)
  const google = new URL(calendarUrl('google', guestUrl, schedule, organizerUrl))
  assert.equal(google.origin, 'https://calendar.google.com')
  assert.equal(google.hash, '')
  assert.deepEqual(Object.fromEntries(google.searchParams), {
    action: 'TEMPLATE', text: title, dates: '20270131T234500Z/20270201T003000Z', details: guestUrl,
  })
  for (const [key, origin] of [['outlook', 'https://outlook.live.com'], ['microsoft', 'https://outlook.office.com']]) {
    const url = new URL(calendarUrl(key, guestUrl, schedule, organizerUrl))
    assert.equal(url.origin, origin)
    assert.equal(url.hash, '')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      path: '/calendar/action/compose', rru: 'addevent', subject: title,
      startdt: '2027-01-31T23:45:00Z', enddt: '2027-02-01T00:30:00Z', body: guestUrl,
    })
  }
})

test('organizer, foreign, decorated, and malformed links cannot be exported', async () => {
  const { guestUrl, organizerUrl } = await createInvite({}, page)
  for (const invalid of [organizerUrl, guestUrl.replace(page, 'https://example.net/'), guestUrl + '&tag=1',
    guestUrl.replace('#', '?sensitive=x#'), guestUrl.replace(page, page + 'other/'), '', null]) {
    assert.throws(() => calendarText(invalid, schedule, page))
    assert.throws(() => calendarUrl('google', invalid, schedule, page))
  }
  assert.throws(() => calendarUrl('__proto__', guestUrl, schedule, page))
  assert.throws(() => calendarText(guestUrl, null, page))
  const open = await createInvite({ mode: 'open' }, page)
  assert.ok(unfold(calendarText(open.guestUrl, schedule, page)).includes('SUMMARY:Room to Meet\r\n'))
})
