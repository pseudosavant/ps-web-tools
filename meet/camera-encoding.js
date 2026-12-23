// WebRTC negotiates the full codec list first. Then select an outgoing
// camera codec from that list. Do not constrain the peer's encoder, alter
// screen sharing or remove repair codecs to express a local preference.
const video = /^video\/(VP8|VP9|H264|AV1|H265)$/i

function configuration(codec, size) {
  // Keep the format parameters. Different profiles and packetization
  // modes of the same codec can take different paths on the same device.
  const contentType = codec.mimeType + (codec.sdpFmtpLine ? ';' + codec.sdpFmtpLine : '')
  return { type: 'webrtc', video: { ...size, contentType } }
}

export function sameCodec(a, b) {
  return !!a && !!b && a.payloadType === b.payloadType && a.mimeType === b.mimeType &&
    a.clockRate === b.clockRate && a.sdpFmtpLine === b.sdpFmtpLine
}

export class CameraEncoders {
  #cache = new Map()

  async alternate(codecs, size, current) {
    // Require a different profile with the same packetization mode.
    // Reusing a payload type or changing only the level need not reinitialize
    // the encoder. Never synthesize a profile that the peer did not offer.
    const profile = current?.sdpFmtpLine?.match(/\bprofile-level-id=(42|4d)/i)?.[1]?.toLowerCase()
    if (!profile || !/^video\/H264$/i.test(current.mimeType)) return
    const other = profile === '42' ? /\bprofile-level-id=4d/i : /\bprofile-level-id=42/i
    const candidates = codecs.filter(c => /^video\/H264$/i.test(c.mimeType) &&
      c.payloadType !== current.payloadType && /\bpacketization-mode=1\b/.test(c.sdpFmtpLine) && other.test(c.sdpFmtpLine))
    return this.choose(candidates, size, true)
  }

  // The browser's power-efficient flag is a hint. Both it and actual
  // acceleration can change under load. Keep these queries local and
  // short-lived. A slow or missing capability result never delays video.
  async choose(codecs, size, hardware) {
    const capabilities = globalThis.navigator?.mediaCapabilities
    if (!capabilities?.encodingInfo) return
    const candidates = codecs.filter(c => video.test(c.mimeType))
    const matches = await Promise.all(candidates.map(codec => {
      const config = configuration(codec, size)
      const key = JSON.stringify(config)
      if (!this.#cache.has(key)) {
        if (this.#cache.size >= 48) this.#cache.delete(this.#cache.keys().next().value)
        this.#cache.set(key, Promise.resolve().then(() => capabilities.encodingInfo(config)).catch(() => null))
      }
      return this.#cache.get(key)
    }))
    // Keep negotiated order for ties. Unknown is different from software.
    const i = matches.findIndex(info => info?.supported && info.smooth && info.powerEfficient === hardware)
    return candidates[i]
  }
}
