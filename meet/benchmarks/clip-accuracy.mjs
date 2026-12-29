// Offline English speech benchmark. Keep times tied to the recognizer's
// original character positions, even when normalization changes word length.
const numbers = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ')
const equivalents = new Map([
  ...numbers.map((word, i) => [word, String(i)]),
  ['mister', 'mr'], ['missus', 'mrs'], ['miz', 'ms'], ['doctor', 'dr'], ['professor', 'prof'],
])

function tokens({ startMs, endMs, text }) {
  const line = text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/gu, ' ').replaceAll('-->', '→').trim()
  const length = Array.from(line).length
  const words = []
  let previous = 0, position = 0
  // Hyphens and punctuation separate words. Ignore internal apostrophes.
  for (const match of line.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu)) {
    position += Array.from(line.slice(previous, match.index)).length
    previous = match.index
    const word = match[0].normalize('NFC').toLowerCase().replace(/['’]/gu, '')
    const time = startMs + Math.round((endMs - startMs) * position / length)
    words.push({ key: equivalents.get(word) ?? word, time })
  }
  return words
}

// Store two cost rows and a byte per cell for deterministic traceback.
// On ties prefer a match/substitution, then deletion, then insertion.
function align(reference, heard) {
  const width = heard.length + 1
  const path = new Uint8Array((reference.length + 1) * width)
  let prev = Uint32Array.from({ length: width }, (_, j) => j)
  let next = new Uint32Array(width)
  for (let i = 1; i <= reference.length; i++) {
    next[0] = i
    for (let j = 1; j < width; j++) {
      const diagonal = prev[j - 1] + Number(reference[i - 1].key !== heard[j - 1].key)
      const best = Math.min(diagonal, prev[j] + 1, next[j - 1] + 1)
      next[j] = best
      path[i * width + j] = best === diagonal ? 0 : best === prev[j] + 1 ? 1 : 2
    }
    const tmp = prev
    prev = next
    next = tmp
  }

  let i = reference.length, j = heard.length
  let insertions = 0, deletions = 0, substitutions = 0
  const timingMs = [], rowTimingMs = []
  const matched = new Int32Array(j).fill(-1)
  while (i || j) {
    const step = path[i * width + j]
    if (!j || step === 1) {
      deletions++
      i--
    } else if (!i || step === 2) {
      insertions++
      j--
    } else {
      const expected = reference[--i], actual = heard[--j]
      if (expected.key !== actual.key) substitutions++
      else {
        matched[j] = i
        if (expected.onset !== undefined) {
          timingMs.push(Math.abs(expected.onset - actual.time))
          if (actual.first) rowTimingMs.push(Math.abs(expected.onset - actual.time))
        }
      }
    }
  }
  return { matched, insertions, deletions, substitutions, timingMs: timingMs.reverse(), rowTimingMs: rowTimingMs.reverse() }
}

export function score(sentences, clips) {
  const reference = sentences.flatMap(sentence => {
    const words = tokens(sentence)
    if (words.length) words[0].onset = sentence.startMs
    return words
  })
  const groups = clips.map(tokens)
  for (const group of groups) if (group.length) group[0].first = true
  const heard = groups.flat()
  const { matched, insertions, deletions, substitutions, timingMs, rowTimingMs } = align(reference, heard)
  let cleanJoins = 0, at = 0
  for (let i = 1; i < groups.length; i++) {
    at += groups[i - 1].length
    if (!groups[i - 1].length || !groups[i].length) continue
    // Three recognized words per side, clipped at the recording edges.
    // Consecutive reference indices also rule out deletions in the window.
    const from = Math.max(0, at - 3), to = Math.min(matched.length, at + 3)
    if (matched[from] < 0 || (at < 3 && matched[from] !== 0) ||
        (at + 3 > matched.length && matched[to - 1] !== reference.length - 1)) continue
    if (matched.subarray(from, to).every((index, k) => index === matched[from] + k)) cleanJoins++
  }
  return {
    words: reference.length, edits: insertions + deletions + substitutions,
    insertions, deletions, substitutions, joins: Math.max(0, clips.length - 1), cleanJoins, timingMs, rowTimingMs,
  }
}
