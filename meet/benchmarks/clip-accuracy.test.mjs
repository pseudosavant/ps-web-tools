import { test } from 'node:test'
import assert from 'node:assert/strict'
import { score } from './clip-accuracy.mjs'

function sentence(text, startMs = 0, endMs = 1000) {
  return { startMs, endMs, text }
}

test('the same words with numeral, punctuation and title formatting count as a clean join', () => {
  const expected = [sentence('Doctor Green has twenty boxes in storage.')]
  const heard = [sentence('Dr. Green has'), sentence('20 boxes in storage.', 1000, 2000)]
  const result = score(expected, heard)
  assert.equal(result.words, 7)
  assert.equal(result.edits, 0)
  assert.equal(result.cleanJoins, 1)
})

test('missing or repeated words at a join count, even with no recognition on one side', () => {
  const ref = [sentence('The team can meet after lunch tomorrow.')]
  for (const [a, b, error] of [
    ['The team can', 'after lunch tomorrow.', 'deletions'],
    ['The team can meet', 'meet after lunch tomorrow.', 'insertions'],
    ['The team can', 'eat after lunch tomorrow.', 'substitutions'],
  ]) {
    const scored = score(ref, [sentence(a), sentence(b)])
    assert.equal(scored.joins, 1)
    assert.equal(scored.cleanJoins, 0)
    assert.equal(scored.edits, 1)
    assert.equal(scored[error], 1)
  }
  assert.equal(score(ref, [...ref, sentence('')]).cleanJoins, 0)
})

test('time errors use the original text position of each aligned first word', () => {
  const ref = [sentence('One.', 100, 400), sentence('Two.', 400, 800)]
  assert.deepEqual(score(ref, [sentence('One. Two.', 0, 900)]).timingMs, [100, 100])
  assert.deepEqual(score(ref, [sentence('One. Three.', 0, 900)]).timingMs, [100])
})
