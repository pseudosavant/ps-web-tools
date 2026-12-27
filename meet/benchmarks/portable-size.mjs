// Size model only. Does not emit HTML or copy files into the public app.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const groups = new Map()
function add(group, file) {
  const binary = /\.(?:bin|wasm|png|webp)$/.test(file)
  const data = readFileSync(join(root, file))
  // Normalize Windows checkouts so text sizes describe the repository.
  const source = binary ? data : Buffer.from(data.toString().replaceAll('\r\n', '\n'))
  const compressed = gzipSync(source, { level: 9 })
  const shorter = compressed.length < source.length ? compressed : source
  const list = groups.get(group) ?? []
  list.push({ file, source, simple: binary ? source.toString('base64') : source.toString(),
    packed: shorter.toString('base64') })
  groups.set(group, list)
}
for (const file of readdirSync(root).sort()) {
  if (/^(?!sw\.js$).+\.(?:css|js)$/.test(file) || ['index.html', 'controls.png', 'icon-192.png'].includes(file)) {
    add('App', file)
  }
}
for (const file of readdirSync(join(root, 'vendor')).sort()) {
  if (/\.(?:js|txt)$/.test(file)) add('Libraries and notices', 'vendor/' + file)
}
for (const [group, folder, pattern] of [
  ['Translations', 'locales', /\.json$/],
  ['Backgrounds', 'backgrounds', /\.webp$/],
  ['Framing', 'vendor/framing', /(?:LICENSE|\.wasm|\.bin)$/],
  ['Longpipe', 'vendor/background-effects/longpipe', /(?:LICENSE|\.js|\.bin)$/],
]) {
  for (const file of readdirSync(join(root, folder)).sort()) if (pattern.test(file)) {
    add(file === 'model_xl.packed.bin' ? 'XL' : group, folder + '/' + file)
  }
}
const files = [...groups.values()].flat()
const totals = list => {
  const simple = Buffer.from(list.map(item => item.simple).join(''))
  const packed = Buffer.from(list.map(item => item.packed).join(''))
  return { files: list.length, raw: list.reduce((sum, item) => sum + item.source.length, 0),
    simple: simple.length, packed: packed.length, httpGzip: gzipSync(packed).length }
}
for (const [group, entries] of groups) console.log(group, totals(entries))
console.log('All', totals(files))
console.log('Without XL', totals(files.filter(item => !item.file.endsWith('model_xl.packed.bin'))))
