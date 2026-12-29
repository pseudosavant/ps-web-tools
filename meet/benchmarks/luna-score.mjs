// Offline scoring for the paid experiment. Never opens an API key.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({ options: {
  misses: { type: 'boolean' }, pool: { type: 'boolean' },
}, allowPositionals: true })
assert(positionals.length, 'Provide result JSONL paths')
const read = name => readFile(new URL(name + '.json', import.meta.url), 'utf8').then(JSON.parse)
const data = await Promise.all(['recap-fixtures','recap-stress','paragraph-fixtures','paragraph-speech','paragraph-holdout'].map(read))
const fixtures = new Map(data.flat().map(f => [f.id, f]))
const groups = new Map()
const rejected = new Map()
const quantile = (numbers, p) => {
  const v = [...numbers].sort((a,b) => a - b)
  if (!v.length) return null
  if (p === .5 && !(v.length % 2)) return (v[v.length/2-1] + v[v.length/2]) / 2
  return v[Math.ceil(v.length * p) - 1]
}
const sum = items => items.reduce((a, b) => a + b, 0)
const mean = items => sum(items) / items.length
const usd = row => {
  const [input, output] = row.effort === 'mini' ? [.75, 4.5] : [.1, .5]
  return ((row.input - row.cached * .9) * input + row.output * output) / 1e6
}
function inspect(r, ...failure) {
  if (values.misses) console.error(r.lane, r.effort, r.pass, r.id, ...failure)
}
function facts(r, f) {
  let matches = 0, timed = 0, expected = 0, extras = 0
  for (const section of ['decision','action','question']) {
    const answers = r.notes?.[section + 's'] || []
    const refs = [f[section]].flat()
    for (const ref of refs) {
      expected++
      const hits = answers.filter(({ text }) => ref.required.every(re => new RegExp(re,'iu').test(text)) &&
        ref.forbidden.every(re => !new RegExp(re,'iu').test(text)))
      if (hits.length) matches++
      if (hits.some(item => item.time === ref.time)) timed++
      else inspect(r, section, ref.time, JSON.stringify(hits.length ? hits : answers))
    }
    if (answers.length > refs.length) {
      extras += answers.length - refs.length
      inspect(r, 'extra', section, JSON.stringify(answers))
    }
  }
  return { matches, timed, expected, extras }
}
function boundaries(r, f) {
  const sep = /^(ja|zh)/.test(f.language) ? '' : ' '
  const parts = f.paragraphs.map(p => ['unpunctuated','stripped'].includes(r.lane) ? p.replace(/[。！？.?؟!।]/gu, '') : p)
  const text = parts.join(sep)
  // Ground truth comes only from the original fixture. No sentence tokenizer.
  const gold = parts.slice(1).map((_,i) => parts.slice(0,i+1).join(sep).length + sep.length)
  const used = new Set(), quotes = r.notes?.newParagraphs || []
  let invalid = 0
  for (const quote of quotes) {
    const start = text.indexOf(quote)
    if (!quote || start <= 0 || text.lastIndexOf(quote) !== start || used.has(start)) {
      invalid++
      inspect(r, 'no unique internal match', quote)
      continue
    }
    used.add(start)
    if (!gold.includes(start)) inspect(r, 'off target', quote)
  }
  for (const index of gold) if (!used.has(index)) inspect(r,'missing',text.slice(index,index+26))
  return { matches: gold.filter(index => used.has(index)).length, expected: gold.length, offered: quotes.length, invalid,
    perfect: Number(gold.length === quotes.length && gold.every(i => used.has(i))) }
}
for (const path of positionals) {
  for (const line of (await readFile(path,'utf8')).trim().split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line)
    const suite = values.pool && ['reading','speech','holdout','stripped'].includes(row.lane) ? 'pooled' : row.lane
    const key = suite + '/' + row.effort + (row.limit > 3500 ? '-extended' : '')
    if (row.status === 'http_error') {
      rejected.set(key, (rejected.get(key) || 0) + 1)
      continue
    }
    if (!groups.has(key)) groups.set(key, [])
    const f = fixtures.get(row.id)
    assert(f, 'Unknown fixture')
    if (row.lane === 'meeting') {
      const paragraphKey = key.replace('meeting/', 'meeting-breaks/')
      if (!groups.has(paragraphKey)) groups.set(paragraphKey, [])
      groups.get(paragraphKey).push({ ...row, ...boundaries(row, fixtures.get('repair-cafe')) })
    }
    groups.get(key).push({ ...row, ...(f.transcript ? facts(row, f) : boundaries(row, f)) })
  }
}
for (const [key, rows] of groups) {
  const ok = rows.filter(r => r.status === 'completed' && r.notes?.language === 'en')
  const durations = ok.map(row => row.ms), total = field => sum(rows.map(r => r[field]))
  // The meeting lane scores one request twice. Attribute usage only to the recap.
  const billing = key.startsWith('meeting-breaks/') ? {} : {
    input: total('input'), output: total('output'), cached: total('cached'),
    usd: +sum(rows.filter(row => row.input).map(usd)).toFixed(6),
  }
  console.log(JSON.stringify({ key, n:rows.length, rejected:rejected.get(key) || 0, ok:ok.length, p50:quantile(durations,.5), p95:quantile(durations,.95),
    meanReasoning:ok.length ? Math.round(mean(ok.map(r=>r.reasoning))) : null,
    ...billing, matches:total('matches'), expected:total('expected'),
    ...(rows[0].timed === undefined ? { offered:total('offered'), invalid:total('invalid'), perfect:total('perfect') } :
      { correctTime:total('timed'), extras:total('extras') }) }))
}
