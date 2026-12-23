// Compare schedules without changing the samples, arithmetic or precision.
import assert from 'node:assert/strict'

export function candidate(original, trial) {
  if (trial === 'constant') return original.replace('return Field(pos, disturbance());', 'return Field(pos, 1.);')
  const match = original.match(/for \(var i = 0u; i < 96u; i\+\+\) \{([\s\S]*?)\n      \}/)
  assert.ok(match)
  const count = Number(trial)
  assert.ok([2, 4, 8, 16].includes(count))
  const body = Array.from({length: count}, (_, n) => '{ let i = base + ' + n + 'u;' + match[1] + '\n      }')
  return original.replace(match[0], 'for (var base = 0u; base < 96u; base += ' + count + 'u) {\n' + body.join('\n') + '\n      }')
}
