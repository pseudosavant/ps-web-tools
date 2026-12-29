import { captions, spaceBetween, speakerTurns, stamp } from './transcript.js'

// Regeneration starts with the same microphone timeline as the first pass.
// Only rejoin fragments created inside one cue. Never remove real anchors.
function originalCues(cues) {
  if (!cues.some(cue => cue.paragraph)) return cues
  const original = []
  for (const cue of cues) {
    if (!cue.paragraph) original.push(cue)
    else if (cue.joiner === undefined) {
      const { speaker, text, start, end } = cue
      original.push({ speaker, text, start, end })
    } else {
      const prev = original.at(-1)
      original[original.length - 1] = { ...prev, text: prev.text + cue.joiner + cue.text, end: cue.end }
    }
  }
  return original
}

function locations(turn) {
  let index = 0, last
  return (turn.parts || [turn]).map(cue => {
    if (last) index += last.text.length + spaceBetween(last.text, cue.text).length
    last = cue
    return { cue, index }
  })
}

// An anchor is evidence only if its exact opening occurs once. The model
// sees continuous speech and supplies neither character counts nor times
// for paragraph breaks. Protect grapheme clusters and embedded word matches.
let graphemes
function validStart(text, index) {
  if (index < 1 || index >= text.length || /\s/u.test(text[index])) return false
  if (/\s/u.test(text[index - 1])) return true
  if (Intl.Segmenter) {
    graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    if (graphemes.segment(text).containing(index)?.index !== index) return false
  } else if (/[\uDC00-\uDFFF\p{M}\u200d]/u.test(text[index])) return false
  // Unspaced writing systems need no punctuation or spaces at a break.
  const word = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Devanagari}\p{N}]/u
  return !(word.test(text[index - 1]) && word.test(text[index]))
}

function openings(turns, phrases) {
  const breaks = new Map()
  if (!phrases?.length) return breaks
  const text = turns.map(turn => turn.text).join('\n')
  let last = -1, i = 0, base = 0
  for (const quote of phrases) {
    if (typeof quote !== 'string' || quote.length < 2 || quote.includes('\n')) continue
    const at = text.indexOf(quote)
    if (at <= last || text.indexOf(quote, at + 1) !== -1) continue
    // A bad suggestion from a later speaker must not advance the cursor.
    let next = i, offset = base
    while (at >= offset + turns[next].text.length) offset += turns[next++].text.length + 1
    const turn = turns[next], index = at - offset
    if (turn.text.length < 140 && turn.end - turn.start < 12000) continue
    if (!validStart(turn.text, index)) continue
    if (!breaks.has(turn)) breaks.set(turn, [])
    breaks.get(turn).push(index)
    i = next
    base = offset
    last = at
  }
  return breaks
}

// A conservative local fallback for transcript-only mode, failed summaries
// and long turns with no usable suggestions. Leave unpunctuated text alone.
let sentences
function localBreaks(turn) {
  const duration = turn.end - turn.start
  if (!Intl.Segmenter || duration <= 40000 && turn.text.length <= 600) return []
  sentences ??= new Intl.Segmenter(undefined, { granularity: 'sentence' })
  const starts = []
  let from = 0, count = 0
  for (const { index, segment } of sentences.segment(turn.text)) {
    const to = index + segment.length
    if (to === turn.text.length) break
    const length = to - from, remaining = turn.text.length - to
    count++
    if (count < 3 && length < 360 || length < 120 && duration * length / turn.text.length < 14000) continue
    if (remaining < 90 && duration * remaining / turn.text.length < 7000) break
    if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|(?:[a-z]\.)+[a-z])\.$/iu.test(segment.trimEnd())) continue
    starts.push(to)
    from = to
    count = 0
  }
  return starts
}

function splitTurn(turn, starts, next, budget) {
  if (!starts.length) return turn.parts || [turn]
  const parts = locations(turn)
  const result = []
  let n = 0, prior = turn.start
  for (const [i, { cue, index }] of parts.entries()) {
    let current = cue, from = 0
    while (starts[n] < index + cue.text.length) {
      const pos = starts[n++] - index
      const time = cue.start + Math.round((cue.end - cue.start) * pos / cue.text.length)
      // Never reorder overlapping speakers, create empty cues or exceed
      // the existing archive limit. Use measured starts wherever possible.
      const after = parts[i + 1]?.cue.start ?? next
      if (time - prior < 1000 || turn.end - time < 1000 || time >= cue.end ||
          pos && (time >= after || !budget.left)) continue
      const text = cue.text.slice(pos)
      if (pos) {
        const prefix = cue.text.slice(from, pos)
        const left = prefix.trimEnd()
        if (!left) continue
        result.push({ ...current, text: left, end: time })
        current = { speaker: cue.speaker, start: time, end: cue.end, text, joiner: prefix.slice(left.length) }
        budget.left--
      } else current = { ...cue }
      current.paragraph = true
      prior = time
      from = pos
    }
    result.push(current)
  }
  return result
}

export function prepareTranscript(cues, gaps) {
  const source = originalCues(cues)
  const turns = speakerTurns(source, gaps)
  let byTime
  function sourceTime(time, quote) {
    // Speakers can share a timestamp, so require a single match across
    // all turns starting in that second. Keep the original time on doubt.
    if (!byTime) {
      byTime = new Map()
      for (const turn of turns) {
        const key = stamp(turn.start)
        if (!byTime.has(key)) byTime.set(key, [])
        byTime.get(key).push(turn)
      }
    }
    let matched
    for (const turn of byTime.get(time) || []) {
      const at = turn.text.indexOf(quote)
      if (at < 0) continue
      if (matched || turn.text.indexOf(quote, at + 1) !== -1) return time
      const { cue } = locations(turn).findLast(part => part.index <= at)
      matched = stamp(cue.start)
    }
    return matched ?? time
  }
  function layout(phrases) {
    const breaks = openings(turns, phrases)
    const budget = { left: Math.max(0, 100000 - source.length) }
    const rows = turns.flatMap((turn, i) => splitTurn(turn, breaks.get(turn) || localBreaks(turn),
      turns[i + 1]?.start ?? Infinity, budget))
    return rows.length === source.length && rows.every((row, i) => row === source[i]) ? source : rows
  }
  return { input: () => captions(turns, 'summary'), sourceTime, layout }
}
