import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInvite } from '../invite.js'
import { drawGuestInviteQr } from '../invite-qr.js'

const page = 'https://example.test/ps-web-tools/meet/'

function recordingCanvas() {
  const fills = []
  const styles = new Map()
  return {
    width: 1, height: 1, fills, styles,
    style: { setProperty: (key, value) => styles.set(key, value) },
    getContext() {
      return {
        fillStyle: null,
        fillRect(...bounds) { fills.push([this.fillStyle, ...bounds]) },
      }
    },
  }
}

test('a guest invite with the longest Unicode title gets a square code with a four-module quiet zone', async () => {
  const { guestUrl } = await createInvite({ title: '🚀'.repeat(64) }, page)
  const canvas = recordingCanvas()
  drawGuestInviteQr(canvas, guestUrl)
  assert.equal(canvas.width, canvas.height)
  assert.equal(canvas.styles.get('--qr-grid-size'), `${canvas.width / 5}px`)
  assert.deepEqual(canvas.fills[0], ['#fff', 0, 0, canvas.width, canvas.height])
  assert.ok(canvas.fills.length > 100)
  assert.ok(canvas.fills.slice(1).every(([color, x, y, width, height]) => color === '#000' && width === 5 && height === 5 &&
    x >= 20 && y >= 20 && x + width <= canvas.width - 20 && y + height <= canvas.height - 20))
})

test('the QR renderer rejects organizer credentials, unrelated URLs, and non-web protocols', async () => {
  const { guestUrl, organizerUrl } = await createInvite({}, page)
  const canvas = recordingCanvas()
  assert.throws(() => drawGuestInviteQr(canvas, organizerUrl), /guest invite/)
  assert.throws(() => drawGuestInviteQr(canvas, page), /guest invite/)
  assert.throws(() => drawGuestInviteQr(canvas, guestUrl.replace('https:', 'mailto:')), /guest invite/)
  assert.equal(canvas.fills.length, 0)
})
