import { readInvite } from './invite.js'
import { qrcode } from './vendor/qrcode-generator-2.0.4.js'

const quietModules = 4
const pixelsPerModule = 5
const utf8 = new TextEncoder()
qrcode.stringToBytes = text => utf8.encode(text)

export function drawGuestInviteQr(canvas, guestUrl) {
  const invite = typeof guestUrl === 'string' && readInvite(guestUrl)
  if (!invite || invite.isOrganizer || !['https:', 'http:'].includes(new URL(guestUrl).protocol)) {
    throw new Error('A guest invite is required to create a QR code.')
  }

  const qr = qrcode(0, 'M')
  qr.addData(guestUrl, 'Byte')
  qr.make()
  const modules = qr.getModuleCount()
  const gridSize = modules + quietModules * 2
  const size = gridSize * pixelsPerModule
  canvas.width = canvas.height = size
  canvas.style?.setProperty('--qr-grid-size', `${gridSize}px`)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser could not draw the QR code.')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, size, size)
  context.fillStyle = '#000'
  for (let row = 0; row < modules; row++) {
    for (let column = 0; column < modules; column++) {
      if (qr.isDark(row, column)) {
        context.fillRect((column + quietModules) * pixelsPerModule, (row + quietModules) * pixelsPerModule, pixelsPerModule, pixelsPerModule)
      }
    }
  }
}

export function clearGuestQr() {
  document.getElementById('guest-qr').open = false
  document.getElementById('guest-qr-image').hidden = true
  document.getElementById('guest-qr-error').hidden = true
  const canvas = document.getElementById('guest-qr-canvas')
  canvas.width = canvas.height = 1
}

export function renderGuestQr(guestUrl, expanded = false) {
  clearGuestQr()
  try {
    drawGuestInviteQr(document.getElementById('guest-qr-canvas'), guestUrl)
    document.getElementById('guest-qr-image').hidden = false
  } catch {
    document.getElementById('guest-qr-error').hidden = false
  }
  document.getElementById('guest-qr').open = expanded
}
