// Compare two local runs of screens.mjs. Open comparison.html from the new run.
import { readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const { SCREEN_BASELINE, SCREEN_DIR, PLAYWRIGHT_PATH, CHROME_PATH } = process.env
if (!SCREEN_BASELINE || !SCREEN_DIR) throw new Error('Set SCREEN_BASELINE and SCREEN_DIR to two capture folders')
const baseline = await realpath(SCREEN_BASELINE)
const output = await realpath(SCREEN_DIR)
const repository = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
if (baseline === output || output === repository || output.startsWith(repository + sep)) {
  throw new Error('Use a separate SCREEN_DIR outside the repository')
}

const devices = { desktop: [1440, 900], phone: [390, 844] }
const limits = { channel: 32, stablePercent: 0.2, patchPixels: 512, livePercent: 1.8, extraScroll: 8 }
const live = new Set((
  'Copy-manually Video-preview Waiting-room Admit People Confirm-removal Rename Connections Gallery Pinned ' +
  'Video-fullscreen Meeting-fullscreen Participant Reactions Share-screen Sharing Shared-screen Chat-empty ' +
  'Share-with-audio Zoomed-screen Chat Chat-search Formatting Files File-offer Offered-file More Recording-setup Recording-notice Recording-live ' +
  'Recording-details Recordings Delete-recording Transcription Track-selection Leave'
).split(' '))

async function inventory(folder) {
  const rows = JSON.parse(await readFile(join(folder, 'screens.json'), 'utf8'))
  if (!Array.isArray(rows) || !rows.length) throw new Error('Expected a nonempty screens.json in ' + folder)
  const records = new Map()
  const files = new Set((await readdir(folder, { withFileTypes: true }))
    .filter(entry => entry.isFile() && /^[\w-]+-(desktop|phone)\.jpg$/.test(entry.name))
    .map(entry => entry.name))
  for (const row of rows) {
    if (!/^[\w-]+$/.test(row.name) || !Object.hasOwn(devices, row.device) ||
        row.file !== row.name + '-' + row.device + '.jpg') throw new Error('Invalid screens.json entry in ' + folder)
    const { file, overflow, clipped, scroll } = row
    const issues = []
    if (records.has(file)) issues.push('Duplicate entry')
    if (!files.has(file)) issues.push('Missing JPEG')
    if (![overflow, scroll].every(Number.isFinite) || !Array.isArray(clipped)) issues.push('Invalid layout metrics')
    records.set(file, { overflow, clipped, scroll, issues })
  }
  return { folder, records, files }
}

// Run inside Chromium. Ignore normal JPEG noise and animation within the
// green synthetic camera area. If a tile disappears the colors no longer match.
async function pixels({ inputs, width, height, qr, dynamic, channel }) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const images = []
  for (const input of inputs) {
    const image = new Image()
    image.src = 'data:image/jpeg;base64,' + input
    await image.decode()
    if (image.width !== width || image.height !== height) throw new Error('Unexpected size ' + image.width + '×' + image.height)
    ctx.drawImage(image, 0, 0)
    images.push(ctx.getImageData(0, 0, width, height).data)
  }
  const [a, b] = images
  const cols = Math.ceil(width / 32)
  const grid = new Uint16Array(cols * Math.ceil(height / 32))
  const green = (data, i) => data[i + 1] > 32 && data[i + 1] > 1.4 * Math.max(data[i], data[i + 2])
  // Detect the QR square via the solid top left finder. Ignore generated
  // modules only if the square stays present and in the same position.
  function qrTop(data) {
    const x = width / 2 - 138
    for (let y = 0; y + 276 <= height; y++) {
      const at = (dx, dy) => data[((y + dy) * width + x + dx) * 4]
      const finder = (left, top) => [2, 6, 10, 14, 18, 22, 26].every((offset, index) => {
        const value = at(left + offset, top + 14)
        return index === 1 || index === 5 ? value > 215 : value < 40
      })
      if (at(2, 0) < 40 && finder(0, 0) && finder(248, 0) && finder(0, 248)) return y
    }
  }
  const top = qr && b ? qrTop(a) : undefined
  const nextTop = qr && b ? qrTop(b) : undefined
  const sameQR = top !== undefined && top === nextTop
  let changed = 0, peak = 0, tile = 0
  if (b) for (let i = 0, p = 0; i < a.length; i += 4, p++) {
    if (Math.abs(a[i] - b[i]) <= channel && Math.abs(a[i + 1] - b[i + 1]) <= channel &&
        Math.abs(a[i + 2] - b[i + 2]) <= channel) continue
    if (dynamic && green(a, i) && green(b, i)) continue
    const x = p % width
    const y = Math.floor(p / width)
    if (sameQR && Math.abs(x - width / 2) < 142 && y >= top - 4 && y < top + 280) continue
    changed++
    const index = (y >> 5) * cols + (x >> 5)
    if (++grid[index] > peak) { peak = grid[index]; tile = index }
  }
  return { changed, percent: changed * 100 / (width * height), peak,
    ...(qr && b ? { qrBefore: top, qrAfter: nextTop, qrMasked: sameQR } : {}),
    x: tile % cols * 32, y: Math.floor(tile / cols) * 32 }
}

const before = await inventory(baseline)
const after = await inventory(output)
const names = new Set([...before.records.keys(), ...after.records.keys(), ...before.files, ...after.files]
  .map(file => file.replace(/-(desktop|phone)\.jpg$/, '')))
const rows = []
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined, args: ['--disable-gpu'] })
try {
  const page = await browser.newPage({ offline: true })
  for (const name of names) for (const [device, [width, height]] of Object.entries(devices)) {
    const file = name + '-' + device + '.jpg'
    const prev = before.records.get(file)
    const next = after.records.get(file)
    const issues = []
    const dynamic = live.has(name)
    const row = { name, device, file, dynamic, issues, before: prev, after: next }
    const inputs = []
    for (const [label, run, record] of [['Baseline', before, prev], ['Current', after, next]]) {
      if (!record && (run === after || run.files.has(file) ||
        Object.keys(devices).some(kind => run.records.has(name + '-' + kind + '.jpg')))) {
        issues.push(label + ' missing manifest entry')
      }
      for (const issue of record?.issues || []) issues.push(label + ' ' + issue.toLowerCase())
      if (run.files.has(file)) inputs.push(await readFile(join(run.folder, file)))
    }
    if (next?.overflow > 1) issues.push('Horizontal overflow of ' + next.overflow + ' px')
    if (Array.isArray(next?.clipped) && next.clipped.length) issues.push('Clipped controls: ' + next.clipped.join(', '))
    if (next?.scroll - prev?.scroll > limits.extraScroll) issues.push('Extra scroll of ' + (next.scroll - prev.scroll) + ' px')
    if (inputs.length) {
      if (inputs.length === 2 && inputs[0].equals(inputs[1])) inputs.pop()
      try {
        const metric = await page.evaluate(pixels, { inputs: inputs.map(bytes => bytes.toString('base64')),
          width, height, qr: name === 'Invite-QR', dynamic, channel: limits.channel })
        if (before.files.has(file) && after.files.has(file)) row.pixels = metric
      } catch (error) {
        issues.push('Image check failed: ' + error.message.split('\n')[0])
      }
    }
    const changed = row.pixels?.percent > (dynamic ? limits.livePercent : limits.stablePercent) ||
      (!dynamic && row.pixels?.peak > limits.patchPixels)
    if (!dynamic && changed) issues.push('Visual change above threshold')
    row.status = issues.length ? 'Failed' : !prev ? 'New' : changed ? 'Review' : 'Passed'
    rows.push(row)
  }
} finally {
  await browser.close()
}

const statuses = ['Failed', 'Review', 'New', 'Passed']
const counts = Object.fromEntries(statuses.map(status => [status, rows.filter(row => row.status === status).length]))
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
function shot(run, file, device, label) {
  if (!run.files.has(file)) return '<figure>' + label + ' missing</figure>'
  const path = join(run.folder, file)
  const local = relative(output, path)
  const url = isAbsolute(local) ? pathToFileURL(path).href : local.split(sep).map(encodeURIComponent).join('/')
  const [width, height] = devices[device]
  return `<figure><figcaption>${label}</figcaption><a href="${escape(url)}" target="_blank" rel="noopener">
    <img loading="lazy" width="${width}" height="${height}" alt="${label} ${file}" src="${escape(url)}"></a></figure>`
}
function card({ name, device, file, status, issues, dynamic, pixels }) {
  const delta = pixels ? `${pixels.percent.toFixed(3)}% changed` +
    (pixels.peak ? ` · peak ${pixels.peak}/1024 at ${pixels.x}, ${pixels.y}` : '') : ''
  return `<article data-status="${status}" data-device="${device}" id="${file}">
    <h2><strong>${status}</strong> <a href="#${file}">${name} · ${device}</a></h2>
    <div>${dynamic ? 'Live' : 'Stable'} · ${delta}</div>
    ${issues.length ? '<p>' + escape(issues.join(' · ')) + '</p>' : ''}
    <div class="pair">${shot(before, file, device, 'Before')}${shot(after, file, device, 'After')}</div>
  </article>`
}
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Room to Meet visual comparison</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1480px;color:#123050;background:#edf4fb;font:16px/1.5 system-ui}
header,nav,article{padding:1rem}header,h1,h2,figure{margin:0}h1{font-size:1.5rem}h2{font-size:1.1rem}
nav{display:flex;gap:.6rem;align-items:center;flex-wrap:wrap;position:sticky;top:0;background:#102749;color:white}
input,select{font:inherit;min-width:0;max-width:100%;padding:.25rem}article{margin:1rem;background:white;border-radius:12px;scroll-margin-top:10rem}
a{color:#15538a}strong{color:#06644d}[data-status=Failed] strong,p{color:#a31e32}[data-status=Review] strong,[data-status=New] strong{color:#90500a}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:.5rem;margin-top:.5rem}img{display:block;width:100%;height:auto;border:1px solid #ccd6e0}
[data-device=phone] .pair{max-width:790px;margin-inline:auto}figure{min-width:0}figcaption{font-weight:bold}
@media(max-width:700px){.pair{grid-template-columns:1fr}article{margin:.5rem;padding:.75rem}nav{padding:.5rem}}
</style>
<header><h1>Room to Meet visual comparison</h1>
Stable changes above ${limits.stablePercent}% or ${limits.patchPixels} pixels per 32 × 32 patch fail.
Live changes above ${limits.livePercent}% need review. Select a screenshot for full size.</header>
<nav><select aria-label="Result"><option value="">All (${rows.length})</option>
${statuses.map(s => `<option value="${s}">${s} (${counts[s]})</option>`).join('')}</select>
<select aria-label="Device"><option value="">Both devices</option><option>desktop</option><option>phone</option></select>
<input aria-label="Find a scene" type="search" placeholder="Find a scene"><output aria-live="polite"></output></nav>
<main>${statuses.flatMap(s => rows.filter(row => row.status === s).map(card)).join('\n')}</main>
<script>
const [result, device, search] = document.querySelectorAll('select,input')
function filter() {
  let shown = 0
  for (const el of document.querySelectorAll('article')) {
    el.hidden = (result.value && el.dataset.status !== result.value) || (device.value && el.dataset.device !== device.value) ||
      !el.id.toLowerCase().includes(search.value.trim().toLowerCase())
    if (!el.hidden) shown++
  }
  document.querySelector('output').value = shown + ' shown'
}
document.addEventListener('input', filter)
filter()
</script></html>`

await writeFile(join(output, 'comparison.json'), JSON.stringify({ limits, counts, rows }, null, 2))
await writeFile(join(output, 'comparison.html'), html)
console.log(counts, join(output, 'comparison.html'))
for (const row of rows) if (row.issues.length) console.error(row.file, row.issues.join(' · '))
if (counts.Failed) process.exitCode = 1
