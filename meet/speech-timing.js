// Input chars is Array.from(clean(text)), energy is mean square amplitude
// in contiguous 20 ms frames. Returned positions are clip-relative.
export function speechAnchors(chars, energy, durationMs) {
  // Encoder padding can extend past the meeting's recorded end.
  const count = Math.ceil(durationMs / 20)
  if (count < 150 || count > 3000 || energy.length < count || chars.length < 12 || chars.length > 16384) return
  if (energy.length > count) energy = energy.subarray(0, count)
  let sum = 0
  for (const value of energy) sum += value
  if (!(sum > 0)) return
  const mean = sum / energy.length
  const sorted = energy.slice().sort()
  const floor = sorted[Math.floor(sorted.length / 20)]
  // Find runs 23 dB below the mean, raising the threshold for a steady
  // background. A channel with no clear separation falls back to text.
  const gate = Math.min(mean / 3, Math.max(mean / 200, floor * 1.55))
  const pauses = []
  let voice = 0, quiet = 0
  for (let i = 0; i < energy.length; i++) {
    const sound = energy[i] >= gate
    if (!sound) quiet++
    else {
      if (quiet >= 5 && i > quiet) {
        // Favor a point near the center for long pauses. Leave a little
        // more context on the leading edge of the next phrase.
        const at = i - Math.max(3, quiet / 2 - 1.5)
        const width = Math.min(1, quiet / 15)
        pauses.push({ at, voice: voice - quiet * .025, width })
      }
      quiet = 0
    }
    // Ignore most silence. Keep one frame on each side for soft speech.
    voice += sound || energy[i - 1] >= gate || energy[i + 1] >= gate ? 1 : .05
  }
  if (!pauses.length || voice < .25 * energy.length) return
  const units = new Uint16Array(chars.length + 1)
  for (let i = 0; i < chars.length; i++) units[i + 1] = units[i] + Number(!/\p{P}/u.test(chars[i]))
  if (!units.at(-1)) return
  const scale = voice / units.at(-1)
  // Each candidate ends a chain of matching punctuation and pauses.
  // The penalty for varying speech speed grows with squared timing error,
  // while longer intervening phrases can accumulate more uncertainty.
  const links = [{ index: 0, at: 0, voice: 0, score: 0 }]
  function add(index, at, mass, reward) {
    const link = { index, at, voice: mass, score: -Infinity }
    for (const prev of links) {
      if (prev.index >= index || prev.at >= at) continue
      const expected = (units[index] - units[prev.index]) * scale
      const delta = mass - prev.voice - expected
      const score = prev.score + reward - delta * delta / (25 + 5 * expected)
      if (score > link.score) {
        link.score = score
        link.prev = prev
      }
    }
    links.push(link)
    return link
  }
  for (let i = 1; i < chars.length - 2; i++) {
    if (!/[\p{Sentence_Terminal},:;،、，：；]/u.test(chars[i])) continue
    const strong = /\p{Sentence_Terminal}/u.test(chars[i])
    while (i + 1 < chars.length && /[\p{Sentence_Terminal}\p{Pe}\p{Pf}"'\s]/u.test(chars[i + 1])) i++
    if (i < 2 || i + 3 >= chars.length) continue
    // Only consider pauses within three seconds of predicted speech.
    // Cap the quadratic search even for highly punctuated input.
    const predicted = units[i + 1] * scale
    for (const pause of pauses) {
      if (Math.abs(predicted - pause.voice) > 150) continue
      if (links.length > 512) return
      add(i + 1, pause.at, pause.voice, (strong ? 8 : 4) * (pause.width - .3))
    }
  }
  const tail = add(chars.length, durationMs / 20, voice, 0)
  if (tail.score < .1) return
  const anchors = []
  for (let link = tail; link; link = link.prev) anchors.push({ index: link.index, ms: Math.round(link.at * 20) })
  return anchors.reverse()
}
