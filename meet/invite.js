const invitePrefix = '#meeting='
const version = 1
const tokenPattern = /^[A-Za-z0-9_-]+$/
const admissionModes = new Set(['automatic', 'organizer', 'participants'])
const keyAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' }
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

// Keep natural RTL text and joined emoji. A shared label must stay on one line
// and cannot override the display direction of surrounding controls.
export function meetingLabel(value, max, fallback) {
  if (typeof value !== 'string') return fallback
  const clean = value.replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, '').trim()
  return [...clean].slice(0, max).join('').trimEnd() || fallback
}

export function toToken(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function fromToken(text) {
  if (typeof text !== 'string' || !tokenPattern.test(text)) throw new Error('Invalid encoded value.')
  const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
  if (toToken(bytes) !== text) throw new Error('Invalid encoded value.')
  return bytes
}

export function isToken(text, size) {
  if (typeof text !== 'string' || text.length !== Math.ceil(size * 4 / 3)) return false
  try { return fromToken(text).length === size } catch { return false }
}

export function newToken(size = 16) {
  return toToken(crypto.getRandomValues(new Uint8Array(size)))
}

export function isAdmission(value) {
  return admissionModes.has(value)
}

function meetingTitle(value) {
  return meetingLabel(value, 64, 'Meeting')
}

export async function newSigningKeys() {
  const pair = await crypto.subtle.generateKey(keyAlgorithm, true, ['sign', 'verify'])
  const publicToken = toToken(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  const privateToken = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d
  return { publicToken, privateToken, privateKey: pair.privateKey }
}

export function importVerificationKey(publicToken) {
  return crypto.subtle.importKey('raw', fromToken(publicToken), keyAlgorithm, false, ['verify'])
}

export async function importSigningKey(publicToken, privateToken, verificationKey) {
  const publicBytes = fromToken(publicToken)
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', x: toToken(publicBytes.slice(1, 33)), y: toToken(publicBytes.slice(33)), d: privateToken,
  }, keyAlgorithm, false, ['sign'])
  // Confirm the supplied scalar belongs to the advertised point before granting organizer authority.
  const check = newToken()
  if (!await verify(verificationKey ?? await importVerificationKey(publicToken), check, await sign(key, check))) {
    throw new Error('The private key does not match this meeting link.')
  }
  return key
}

export async function importOrganizerKeys(invite) {
  if (invite.mode === 'open') return { ownerPublic: null, ownerPrivate: null }
  if (invite.mode !== 'controlled') throw new Error('Unknown room type.')
  const ownerPublic = await importVerificationKey(invite.organizerKey)
  const ownerPrivate = invite.isOrganizer
    ? await importSigningKey(invite.organizerKey, invite.organizerPrivateKey, ownerPublic)
    : null
  return { ownerPublic, ownerPrivate }
}

const signatureAlgorithm = { name: 'ECDSA', hash: 'SHA-256' }

export async function sign(privateKey, payload) {
  return toToken(new Uint8Array(await crypto.subtle.sign(signatureAlgorithm, privateKey, encoder.encode(payload))))
}

export async function verify(publicKey, payload, signature) {
  if (!isToken(signature, 64)) return false
  return crypto.subtle.verify(signatureAlgorithm, publicKey, fromToken(signature), encoder.encode(payload))
}

function inviteUrl(invite, privateLink, pageUrl) {
  const url = new URL(pageUrl)
  const encoded = [version, invite.roomId, invite.secret, invite.title, invite.mode, invite.admission, invite.organizerKey]
  if (privateLink) encoded.push(invite.organizerPrivateKey)
  url.username = ''
  url.password = ''
  url.search = ''
  url.hash = invitePrefix + toToken(encoder.encode(JSON.stringify(encoded)))
  return url.href
}

export async function createInvite({ title, mode = 'controlled', admission = 'automatic' } = {}, pageUrl = location.href) {
  if (mode !== 'open' && mode !== 'controlled') throw new Error('Unknown room type.')
  if (!isAdmission(admission)) throw new Error('Unknown admission setting.')
  const keys = mode === 'controlled' ? await newSigningKeys() : null
  const invite = {
    roomId: newToken(),
    secret: newToken(32),
    title: meetingTitle(title),
    mode,
    admission: keys ? admission : 'automatic',
    organizerKey: keys?.publicToken ?? null,
    organizerPrivateKey: keys?.privateToken ?? null,
  }
  return inviteLinks(invite, pageUrl)
}

export function readInvite(url = location.href) {
  try {
    const hash = new URL(url).hash
    if (!hash.startsWith(invitePrefix)) return null
    const fragment = hash.slice(invitePrefix.length)
    if (fragment.length > 1_400) throw new Error()
    const data = JSON.parse(decoder.decode(fromToken(fragment)))
    if (!Array.isArray(data) || (data.length !== 7 && data.length !== 8)) throw new Error()
    const [inviteVersion, roomId, secret, rawTitle, mode, admission, organizerKey, organizerPrivateKey = null] = data
    if (inviteVersion !== version || !isToken(roomId, 16) || !isToken(secret, 32) || typeof rawTitle !== 'string' ||
        [...rawTitle].length > 64 || !isAdmission(admission)) throw new Error()
    const title = meetingTitle(rawTitle)
    if (rawTitle.trimEnd() !== title) throw new Error()
    if (mode === 'controlled') {
      if (!isToken(organizerKey, 65) || fromToken(organizerKey)[0] !== 4 ||
          (data.length === 8 && !isToken(organizerPrivateKey, 32))) throw new Error()
    } else if (mode !== 'open' || organizerKey !== null || data.length !== 7 || admission !== 'automatic') {
      throw new Error()
    }
    return Object.freeze({
      version, roomId, secret, title, mode, admission, organizerKey, organizerPrivateKey,
      isOrganizer: organizerPrivateKey !== null,
    })
  } catch {
    throw new Error('This meeting link is invalid or uses a version this app does not recognize.')
  }
}

// Rebuild both links from validated fields so URL decorations never get forwarded.
export function inviteLinks(invite, pageUrl = location.href) {
  return {
    guestUrl: guestInviteUrl(invite, pageUrl),
    organizerUrl: invite.organizerPrivateKey ? inviteUrl(invite, true, pageUrl) : null,
  }
}

export function guestInviteUrl(invite, pageUrl = location.href) {
  return inviteUrl(invite, false, pageUrl)
}
