// Use local approved PNG fixtures with no remote URLs and no camera access.
// Emit only numeric measurements. Never publish the private fixture folder.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { source, modules, plan, root, chunk, commit } from './region21-renderer.mjs'

const { HD, PLAYWRIGHT_PATH, CHROME_PATH } = process.env
const argv = process.argv.slice(2)
const args = Object.fromEntries(argv.map(item => item.split('=')))
const run = args.run || 'smoke'
const base = +(args.base || 1024)
const parts = (args.methods || (run === 'safety' ? 'tile,crop,warp' : 'base,full,overlay,tile')).split(',')
const grids = parts.map(value => plan(value, base))
const trace = run === 'time' || run === 'smoke'
const alpha = run === 'quality' || run === 'switch' || run === 'static'
const opaque = run === 'safety'
const rounds = +(args.rounds || 18)
const height = +(args.height || 1080)
const strength = +(args.strength || .15)
const count = +(args.frames || 48)
const steps = +(args.steps || 6)
const shift = +(args.shift || 0)
const scenes = args.scenes?.split(',').map(Number)
const suffix = args.out || [run,base,...parts].join('-')
assert.ok(['time','quality','safety','smoke','blur','switch','static','start'].includes(run))
assert.match(suffix,/^[a-zA-Z0-9_-]{1,100}$/)
assert.ok(parts.length && parts.length <= 9 && new Set(parts).size === parts.length)
assert.ok([720,1080].includes(height))
assert.ok([.075,.15,.35,.55,1].includes(strength))
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 80)
assert.ok(Number.isInteger(count) && count >= 1 && count <= 48)
assert.ok(Number.isInteger(shift) && Math.abs(shift) <= 540)
if (alpha || run === 'blur') {
  assert.equal(height,1080)
  assert.equal(parts[0],'base')
}
assert.ok(HD && PLAYWRIGHT_PATH)
const dir = resolve(HD,'round21region')
await mkdir(dir,{recursive:true})
const paths = new Map()
for (const grid of grids) {
  const files = modules(grid, {trace,alpha,opaque})
  for (const [key,value] of files) paths.set(key === chunk ? chunk : grid.method + '/' + key, value)
}
for (const file of ['region21.js','region21-bench.js']) {
  paths.set(file, await readFile(new URL('./' + file, import.meta.url),'utf8'))
}
const classify = source('benchmarks/hd/score.js')
paths.set('classify.js', classify.slice(classify.indexOf('export function classify'), classify.indexOf('const decode')))
const fixtures = []
for (const split of ['hard','holdout']) {
  const folder = resolve(HD, 'round18', split)
  const rows = JSON.parse(await readFile(resolve(folder,'manifest.json')))
  for (const row of rows) {
    assert.ok(/^v\d+-\d\d\.png$/.test(row.image) && row.alpha === row.image.replace('.png','-alpha.png'))
    assert.ok(row.width === 1920 && row.height === 1080 && row.fps > 0)
    if (row.frame >= count || (scenes && !scenes.includes(row.videoId))) continue
    fixtures.push({...row,folder})
  }
}
assert.ok(fixtures.length > 0)
const browser = await createRequire(import.meta.url)(PLAYWRIGHT_PATH).chromium.launch({
  executablePath: CHROME_PATH || undefined
})
const prefix = '/' + randomUUID() + '/meet/'
const server = createServer(async (req,res) => {
  const item = req.url.slice(prefix.length)
  const [key,i] = item.split('/')
  if (req.method !== 'GET' || !req.url.startsWith(prefix) || !/^(image|alpha)\/\d+$/.test(item) || !fixtures[i]) {
    res.writeHead(404).end()
    return
  }
  try {
    const bytes = await readFile(resolve(fixtures[i].folder,fixtures[i][key]))
    res.writeHead(200,{'Content-Type':'image/png', 'Cache-Control':'no-store', 'Content-Length':bytes.length})
    res.end(bytes)
  } catch { res.writeHead(500).end() }
})
try {
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
  const home = 'http://127.0.0.1:' + server.address().port + prefix
  const page = await browser.newPage({serviceWorkers:'block'})
  page.on('console', msg=> console.log(msg.type(), msg.text().slice(0,1024)))
  page.on('pageerror', error=>console.error(error.message.slice(0,1024)))
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const item = url.slice(home.length)
    if (!item) return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'})
    if (paths.has(item)) return route.fulfill({contentType:'text/javascript',body:paths.get(item)})
    if (/^vendor\/background-effects\/longpipe\/([\w-]+\.js|model_xl\.packed\.bin)$/.test(item))
      return route.fulfill({path:resolve(root,item)})
    if (/^(image|alpha)\/\d+$/.test(item)) return route.continue()
    return route.abort()
  })
  await page.goto(home)
  const settings = {run,base,grids,rounds,height,strength,count,shift,steps}
  const start = Date.now()
  const frames = fixtures.map(({fps,frame,videoId})=>({fps,frame,videoId}))
  const { info, rows } = await page.evaluate(async options => (await import('./region21-bench.js')).measure(options),
    {...settings,frames})
  const elapsed = Math.round((Date.now()-start)/100)/10
  await writeFile(resolve(dir,suffix+'.json'), JSON.stringify({
    ...settings,browser:browser.version(),commit,elapsed,info,rows
  }), {flag:'wx'})
  console.log(suffix,rows.length,'rows in',elapsed,'seconds')
} finally { server.close(); await browser.close() }
