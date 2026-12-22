// Isolated research runner. There is no lab endpoint in the meeting app.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { experiments, loadExperiment, videoExperiment } from './experiments.mjs'

const env = process.env
const { chromium } = createRequire(import.meta.url)(env.PLAYWRIGHT_PATH || 'playwright')
const dir = fileURLToPath(new URL('../../', import.meta.url))
let home = 'http://127.0.0.1:4173/meet/'
const options = {
  ...experiments,
  raw: { raw: true, hd: true },
  fixedGL: { original:true },
  fixedWG: { original:true, backend:'webgpu' },
  autoWG: { original:true, backend:'webgpu', live:true },
  live720: { original: true, live: true },
  liveLight: { original:true, live:true, detail:'light' },
  liveXL: { original:true, live:true, detail:'xl' },
  live640: { original:true, fixedSize:{w:640,h:384} },
  live1024: { original:true, fixedSize:{w:1024,h:640} },
  liveFull: { original:true, fixedSize:{w:1280,h:768} },
  liveXLHD: { original:true, live:true, detail:'xl', hd:true },
  liveAuto264: {original:true,live:true,h264:true},
  live640264: {original:true,fixedSize:{w:640,h:384},h264:true},
  liveXL264: {original:true,fixedSize:{w:1024,h:640},h264:true},
  live640HD: { original:true, hd:true, fixedSize:{w:640,h:384} },
  live1024HD: { original:true, hd:true, fixedSize:{w:1024,h:640} },
  live1080: { original: true, live: true, hd: true },
  beta: { original: true },
  canvas: { original: true, hd: true },
  direct: {},
  hd: { hd: true },
  bitmap: { bitmap: true },
  bitmapHD: { hd: true, bitmap: true },
  lightHD: { hd: true, lite: true },
  motion: { motion: true },
  skip: { motion: true, cadence: 2 },
  edge: { edge: true },
  lens: { lens: true },
  learned: { learned: true },
  learnedHD: { hd: true, learned: true },
  lensFine: { lens: true, lensFine: true },
  detailed: { learned: true, lens: true },
  detailedHD: { hd: true, learned: true, lens: true },
  compactHD: { hd: true, lite: true, learned: true, lens: true },
  xl: { xl: true },
  detailXL: { xl: true, learned: true, lens: true },
  detailXLHD: { hd: true, xl: true, learned: true, lens: true },
  xl640: { xl: true, shape: [640,384], learned: true, lens: true },
  xl640HD: { hd: true, xl: true, shape: [640,384], learned: true, lens: true },
  xl832: { xl: true, shape: [832,512], learned: true, lens: true },
  xl960: { xl: true, shape: [960,576], learned: true, lens: true },
  xl1024: { xl: true, shape: [1024,608], learned: true, lens: true },
  small512: { shape: [512,288], learned: true, lens: true },
  small640: { shape: [640,384], learned: true, lens: true },
  small768: { shape: [768,448], learned:true, lens:true },
  small896: { shape: [896,512], learned:true, lens:true },
  small640HD: { shape: [640,384], learned:true, lens:true, hd:true },
  small640H264: { shape: [640,384], learned:true, lens:true, h264:true },
  sparse: { xl: true, motion: true, cadence: 3 },
  hold: { xl: true, motion: 'hold', cadence: 3 },
  adaptive: { xl: true, motion: true, adaptive: true, skipKeyFlow: true, cadence: 4 },
  blocks: { xl: true, motion: 'fast', adaptive: true, skipKeyFlow: true, cadence: 4 },
  blocksHD: { hd: true, xl: true, motion: 'fast', adaptive: true, skipKeyFlow: true, cadence: 4 },
  quickHD: { hd: true, motion: 'fast', learned: true, lens: true, skipKeyFlow: true, cadence: 2 },
  combined: { edge: true, motion: true, lens: true },
  combinedHD: { hd: true, edge: true, motion: true, lens: true },
  highlightHD: { hd: true, learned: true, lensFine: true },
  autoHD: { hd: true, learned: true, lens: true, bitmap: true, auto: true },
  h264HD: { hd: true, learned: true, lens: true, bitmap: true, h264: true },
  auto264HD: { hd: true, learned: true, lens: true, bitmap: true, auto: true, h264: true },
  linkedHD: { hd: true, learned: true, lens: true, linked: true },
  linked264HD: { hd: true, learned: true, lens: true, linked: true, h264: true },
}
for (const key of ['teacher','mixed','labels','cnn','cnn2','tuned','tuned2','supervised','supervised2']) {
  const network = key.startsWith('cnn') ? 'student' : ['teacher','mixed','labels'].includes(key) ? 'fusion' : 'decoder'
  const student = { shape:[640,384], learned:true, lens:true, [network]:key }
  options[key] = student
  options[key+'HD'] = { ...student, hd:true }
  options[key+'H264'] = { ...student, h264:true }
  if (network === 'decoder') {
    for (const [w,h] of [[448,256],[512,288],[576,320],[672,384],[704,416],[736,416],[768,448]]) {
      options[key+w] = { ...student, shape:[w,h] }
      if (w === 672) options[key+'672HD'] = { ...options[key+w], hd:true }
      options['small'+w] ??= { shape:[w,h], learned:true, lens:true }
    }
  }
}
const suite = env.SUITE || 'play'
const cases = (env.CASES || 'beta,canvas,direct,hd').split(',')
const ms = Number(env.DURATION_MS || 5000)
const runs = Number(env.RUNS || 1)
const live = ['play','call'].includes(suite)
assert.ok(live || ['quality','motion','optics','mask','cost','video','burst'].includes(suite))
const assets = new Map()
for (const key of cases) {
  const [base,refine,level] = key.split('~')
  const fit = videoExperiment(base)
  const flags16 = key.split('~')[4]
  if (flags16 && fit) {
    const {settings17} = await import('./trial17.mjs')
    fit.study16 = await settings17(flags16,env.LAB)
    if (fit.study16.gpu) {
      fit.webgpu=true
      fit.verifyInteger=true
    }
    if (fit.study16.encoder) {
      const id = fit.study16.encoder
      const bytes = await readFile(resolve(env.LAB,'encoder',id+'.bin'))
      assert.equal(bytes.length,(await stat(resolve(dir,'vendor/background-effects/longpipe/model_small.f16.bin'))).size)
      assets.set('fixture/encoder-'+id+'.bin',resolve(env.LAB,'encoder',id+'.bin'))
    }
  }
  if(fit && refine) {
    assert.ok(['near','pyramid','protect','wide','stock'].includes(refine))
    if(refine!=='stock') fit.pyramid = JSON.parse(await readFile(resolve(env.LAB,refine+'.json'),'utf8'))
    if(level==='cascade') fit.cascade = true
  }
  if(fit && ['mask','quality','cost'].includes(suite)) fit.hd = env.HD_OUTPUT==='1'
  if(fit && env.PROBES15==='1') fit.probes15 = true
  if (fit) options[key] = fit
}
assert.ok(cases.length && cases.every(name => Object.hasOwn(options, name)))
for (const name of new Set(cases)) {
  options[name] = await loadExperiment(options[name])
  for (const kind of ['student','fusion','decoder']) {
    const key = options[name][kind]
    if (!key) continue
    const models = env.DISTILL_ROOT || fileURLToPath(new URL('./students/',import.meta.url))
    options[name][kind] = JSON.parse(await readFile(resolve(models,key+'.json'),'utf8'))
  }
}
assert.ok(live || !cases.includes('raw'))
assert.ok(Number.isInteger(ms) && ms >= 1000 && Number.isInteger(runs) && runs > 0)
const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
const photos = []
if (suite === 'burst') {
  assets.set('fixture/burst',resolve(env.BURST16 || env.LAB,'data/hd/camera-6-00.png'))
} else if (suite === 'cost') {
  const root = resolve(env.FIXTURES_ROOT)
  const rows = JSON.parse(await readFile(resolve(root,'manifest.json'),'utf8'))
  const file = resolve(root, rows.find(p => p.sourceRow === 6).image)
  assert.ok(file.startsWith(root+sep))
  assets.set('fixture/cost',file)
}
if (live) {
  assert.ok(env.TEST_CAMERA, 'TEST_CAMERA must point to a 1920x1080, 30 fps Y4M file')
  const clip = resolve(env.TEST_CAMERA)
  assert.ok((await stat(clip)).isFile() && clip.endsWith('.y4m'))
  args.push('--use-file-for-fake-video-capture=' + clip)
} else if (suite !== 'optics' && suite !== 'cost' && suite !== 'burst') {
  assert.ok(env.FIXTURES_ROOT, 'Set FIXTURES_ROOT to a P3M benchmark directory')
  const fixtures = resolve(env.FIXTURES_ROOT)
  const pairs = JSON.parse(await readFile(resolve(fixtures, env.CLIPS15==='1' ? 'clips15.json' : 'manifest.json'), 'utf8'))
  assert.ok(Array.isArray(pairs))
  const selected = env.PHOTO_ROWS?.split(',').map(Number)
  for (const pair of pairs) {
    const index = pair.sourceRow
    if (selected && !selected.includes(index)) continue
    if (index < 6) continue
    assert.ok(Number.isInteger(index) && !photos.some(p => p.id === index))
    photos.push({ id: index, portrait: pair.width < pair.height, native:pair.split==='native', direction:pair.direction===true, scene:pair.scene, frame:pair.frame, fps:pair.fps, width:pair.width, height:pair.height })
    for (const type of ['image','alpha']) {
      const path = resolve(fixtures, pair[type])
      assert.ok(path.startsWith(fixtures + sep))
      assets.set('fixture/' + index + '/' + type, path)
    }
  }
  if (suite !== 'video') photos.sort((a,b) => Number(a.portrait)-Number(b.portrait))
  assert.ok(photos.length, 'No evaluation photos found')
  if (selected) assert.equal(photos.length,selected.length)
  if (suite === 'motion') assert.ok([6,7,9].every(id => photos.some(p => p.id === id)), 'Missing motion fixtures')
}
if (cases.some(name => options[name].xl)) {
  assert.ok(env.XL_WEIGHTS, 'Set XL_WEIGHTS to the Longpipe 0.0.5 model_xl.f16.bin file')
  const bytes = await readFile(env.XL_WEIGHTS)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '4f25cb0c267d8966329ea7882afd42a64856786d5de1a276b67eb20f42043fe4')
  assets.set('fixture/xl.bin', resolve(env.XL_WEIGHTS))
}
for (const [tier, digest] of Object.entries({
  medium:'7d8bf5d787da24e679193e70db1e7b9ca62f473ef79d8f14db1604dda8d99dd5',
  large:'40ad8b9f538cf70b89b09a41f916ab441610c9a92ff4222a27071fa22fe92ae9'
})) {
  if (!cases.some(key => options[key].tier === tier)) continue
  const file = resolve(env[tier.toUpperCase()+'_WEIGHTS'])
  assert.equal(createHash('sha256').update(await readFile(file)).digest('hex'), digest)
  assets.set('fixture/'+tier+'.bin', file)
}
for (const [variant, digest] of Object.entries({
  landscape:'a74992eb5f952397d69387aab45c80f6faaec73a9e8bfae263ea28df383fc0cc',
  square:'b0f9be147827c08667fa8eb46c7cb350c8b4978e657b55214e896a9ea69a4c4d'
})) {
  if (!cases.some(key=>options[key].selfie === variant)) continue
  const suffix = variant === 'square' ? '' : '_landscape'
  const file = resolve(env.LAB, 'mediapipe_selfie_segmenter'+suffix+'.f16.bin')
  assert.equal(createHash('sha256').update(await readFile(file)).digest('hex'),digest)
  assets.set('fixture/'+variant+'.bin',file)
}
const browser = await chromium.launch({ executablePath: env.CHROME_PATH || undefined, args })
let fixtures
try {
  if (suite === 'video' && env.DIRECT_FIXTURES === '1') {
    // Keep bulky lossless labels out of the automation protocol. The loopback
    // server can serve only the exact manifest pairs during this one run.
    const prefix = '/'+randomUUID()+'/meet/'
    fixtures = createServer(async (req,res)=>{
      const key = req.url.slice(prefix.length)
      if (req.method !== 'GET' || !req.url.startsWith(prefix) ||
          !/^fixture\/\d+\/(image|alpha)$/.test(key) || !assets.has(key)) {
        res.writeHead(404).end()
        return
      }
      try {
        const bytes=await readFile(assets.get(key))
        res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','Content-Length':bytes.length})
        res.end(bytes)
      } catch { res.writeHead(500).end() }
    })
    await new Promise((ok,fail)=>fixtures.once('error',fail).listen(0,'127.0.0.1',ok))
    home='http://127.0.0.1:'+fixtures.address().port+prefix
  }
  const { gpu } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
  console.log(JSON.stringify({ browser: browser.version(), renderer: gpu.auxAttributes.glRenderer, suite, ms, runs }))
  const context = await browser.newContext({ serviceWorkers: 'block' })
  let trial
  const alpha=!live && suite!=='burst' && options[cases[0]].study16?.alpha
  const layout=!live && suite!=='burst' && options[cases[0]].study16?.layout
  if(!live && suite!=='burst') assert.ok(cases.every(k=>options[k].study16?.alpha===alpha),
    'Separate quality replay by final mask storage')
  if(!live && suite!=='burst') assert.ok(cases.every(k=>options[k].study16?.layout===layout),
    'Separate quality replay by texture layout')
  async function renderSource(path,item) {
    const code=await readFile(path,'utf8')
    if(!layout) return code
    const {history17}=await import('./history17.mjs')
    return history17(code,layout,item)
  }
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const item = url.slice(home.length)
    if (!item) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
    if (trial?.has(item)) return route.fulfill({
      body:trial.get(item),contentType:item.endsWith('.js')?'application/javascript':'application/octet-stream'
    })
    if (fixtures && /^fixture\/\d+\/(image|alpha)$/.test(item)) return route.continue()
    if (assets.has(item)) return route.fulfill({ path: assets.get(item) })
    const path = resolve(dir, item)
    if (!path.startsWith(dir) || !/\.(?:js|bin)$/.test(path)) return route.abort()
    if (env.REFERENCE12 === '1' && /^(?:longpipe-[a-z-]+|background-(?:effects|models))\.js$/.test(item)) {
      // Fetch only known renderer modules from the pinned local beta 12 commit.
      const { execFileSync } = await import('node:child_process')
      const body=execFileSync('git',['show','3e7cb9d28ee9ab2252d83acd458494ded14f7b4c:meet/'+item])
      return route.fulfill({contentType:'application/javascript',body})
    }
    if (alpha && ['longpipe-history-wg.js','longpipe-integer.js'].includes(item)) {
      const {alpha17}=await import('./alpha17.mjs')
      return route.fulfill({contentType:'application/javascript',body:alpha17(item,await readFile(path,'utf8'),alpha)})
    }
    if (item==='longpipe-integer.js' && !live && suite!=='burst' && cases.some(k=>options[k].study16?.gpu)) {
      const mode=options[cases[0]].study16.gpu
      assert.ok(cases.every(k=>options[k].study16?.gpu===mode))
      const {packed16}=await import('./trial16.mjs')
      return route.fulfill({contentType:'application/javascript',body:await packed16(mode)})
    }
    if (item === 'longpipe-webgpu.js' && !live && suite!=='burst' && cases.some(k => options[k].webgpu)) {
      // Instrument the actual WebGPU compositor only inside this private lab.
      const { instrumentGPU } = await import('./wg-lab.mjs')
      const body = instrumentGPU(await renderSource(path,item), suite)
      return route.fulfill({contentType:'application/javascript',body})
    }
    if (layout && ['benchmarks/hd/renderer.js','benchmarks/hd/motion-next.js','benchmarks/hd/temporal.js'].includes(item)) {
      return route.fulfill({contentType:'application/javascript',body:await renderSource(path,item)})
    }
    if (suite === 'call' && item === 'background-models.js' && env.PIN_OUTPUT15 === '1') {
      // Hold a requested HD output even under pressure, only in the lab.
      // Leave model selection and track delivery completely unchanged.
      const original = await readFile(path,'utf8')
      const body = original.replace('return hd && !limited ? 1080 : defaultHeight','return hd ? 1080 : defaultHeight')
      assert.notEqual(body,original)
      return route.fulfill({contentType:'application/javascript',body})
    }
    if (suite === 'call' && item === 'background-effects.js' && env.TRACE_SAMPLES === '1') {
      const source=await readFile(path,'utf8')
      const key='resolution.sample(ms, width, height, frameInterval, limit())'
      assert.ok(source.includes(key))
      const body=source.replace(key,'globalThis.probes ??= []\n    globalThis.probes.push([activeSize.w,ms])\n    '+key)
      return route.fulfill({contentType:'application/javascript',body})
    }
    if (suite === 'video' && item === 'background-models.js') {
      // Replay at source cadence independently of fixture decode and readback.
      const source = await readFile(path,'utf8')
      const body = source.replace(/run\(\) \{\s+const time = performance.now\(\)/,'run(time) {')
      assert.notEqual(body,source)
      return route.fulfill({contentType:'application/javascript',body})
    }
    await route.fulfill({ path })
  })
  if (suite==='video' && env.BATCH_VIDEO==='1') {
    // Decode each test image once for several models. Never time these runs.
    assert.equal(runs,1)
    for(let i=0;i<cases.length;i+=4) {
      const group=cases.slice(i,i+4)
      const page=await context.newPage()
      try {
        await page.goto(home)
        const rows=await page.evaluate(async data=>(await import('./benchmarks/hd/video.js')).group(data),
          {photos,configs:group.map(k=>({...options[k],bitmap:true}))})
        for(const [j,row] of rows.entries()) console.log(JSON.stringify({name:group[j],round:0,bitmap:true,...row}))
      } finally {await page.close()}
    }
  } else for (let round = 0; round < runs; round++) {
    for (const name of round % 2 ? cases.toReversed() : cases) {
      let config = { ...options[name] }
      trial = undefined
      if ((live || suite==='burst') && /^v\d+_/.test(name)) {
        const {trialModules} = await import('./trial14.mjs')
        trial = await trialModules(config,dir)
        const blur15 = name.split('~')[3] || env.BLUR15
        if(config.pyramid || config.cascade || blur15) {
          const { trialRenderer } = await import('./trial15.mjs')
          trial.set('longpipe-webgl.js',await trialRenderer(dir,config,blur15))
        }
        if (config.study16) {
          const {overrides16}=await import('./trial16.mjs')
          await overrides16(trial,config.study16,dir)
          const {override17}=await import('./trial17.mjs')
          await override17(trial,config.study16,dir)
        }
        const [w,h] = config.shape
        config = { original:true, fixedSize:{w,h}, hd:env.HD_OUTPUT==='1', h264:env.PREFER_H264==='1',
          backend:config.study16?.gpu?'webgpu':'webgl',strength15:env.STRENGTH15, pinned:env.PIN_OUTPUT15==='1',delivery:config.study16?.delivery }
      }
      if (env.OUTPUT === 'bitmap' && !config.original && !config.raw && !config.linked && suite !== 'optics') config.bitmap = true
      if (config.linked) assert.ok(live, 'Transferred canvas is only used for live tests')
      if (config.live) assert.ok(live, 'Use play or call with the live camera pipeline')
      const page = await context.newPage()
      page.on('pageerror', error => console.error(error.message))
      page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 350)) })
      try {
        await page.goto(home)
        const params = { config, suite, ms, photos, save: !!env.SAMPLES_DIR }
        if (suite === 'call') {
          const receiver = await browser.newContext({ serviceWorkers: 'block' })
          try {
            await receiver.route('**/*', async route => route.request().url() === home
              ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : route.abort())
            const peer = await receiver.newPage()
            await peer.goto(home)
            await page.exposeFunction('answer', offer => peer.evaluate(async ({offer,delivery}) => {
              const pc = window.pc = new RTCPeerConnection({ iceServers: [] })
              const video = window.player = document.createElement('video')
              video.autoplay = video.muted = true
              window.renderedSizes = []
              window.renderedTimes = []
              window.playoutDelays = []
              const sample = (_, data) => {
                window.renderedSizes.push(data.height)
                window.renderedTimes.push(data.expectedDisplayTime)
                if(Number.isFinite(data.receiveTime)) window.playoutDelays.push(data.expectedDisplayTime-data.receiveTime)
                video.requestVideoFrameCallback(sample)
              }
              video.requestVideoFrameCallback(sample)
              document.body.append(video)
              pc.ontrack = ({ track,receiver }) => {
                if(delivery?.includes('zero') || delivery?.includes('buffer')) {
                  if (!('jitterBufferTarget' in receiver)) throw Error('No jitter target')
                  receiver.jitterBufferTarget=delivery.includes('zero') ? 0 : 45
                }
                video.srcObject = new MediaStream([track])
              }
              await pc.setRemoteDescription(offer)
              await pc.setLocalDescription(await pc.createAnswer())
              if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
                pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') resolve() }
              })
              return pc.localDescription.toJSON()
            }, {offer,delivery:config.delivery}))
            await page.exposeFunction('receiverStats', () => peer.evaluate(async () => {
              const stats = [...(await window.pc.getStats()).values()].find(s => s.type === 'inbound-rtp' && s.kind === 'video')
              const sizes = window.renderedSizes.splice(0)
              const times = window.renderedTimes.splice(0)
              const intervals = times.slice(1).map((v,i)=>v-times[i]).sort((a,b)=>a-b)
              const q = window.player.getVideoPlaybackQuality()
              const delays=window.playoutDelays.splice(0).sort((a,b)=>a-b)
              return { decode:stats?.totalDecodeTime,jitter:stats?.jitterBufferDelay,emitted:stats?.jitterBufferEmittedCount,
                dropped:q.droppedVideoFrames,latency:delays.length?[.5,.95].map(q=>delays[Math.floor(q*delays.length)]):undefined,
                count: stats?.framesDecoded || 0, width: stats?.frameWidth, height: stats?.frameHeight,
                played: q.totalVideoFrames - q.droppedVideoFrames,
                gap95:intervals[Math.floor(intervals.length*.95)], stalls:intervals.filter(v=>v>=100).length,
                shown: sizes.length, minHeight: sizes.length ? Math.min(...sizes) : null, time: performance.now() }
            }))
            const row = await page.evaluate(async p => (await import('./benchmarks/hd/play.js')).measure(p), params)
            console.log(JSON.stringify({ name, round, bitmap: !!config.bitmap, ...row }))
          } finally { await receiver.close() }
        } else {
          const row = await page.evaluate(async p => {
            if (p.suite === 'optics') return (await import('./benchmarks/hd/optics.js')).measure(p)
            if (p.suite === 'burst') return (await import('./benchmarks/hd/burst15.js')).measure(p)
            if (p.suite === 'cost') return (await import('./benchmarks/hd/cost.js')).measure(p)
            if (p.suite === 'video') return (await import('./benchmarks/hd/video.js')).measure(p)
            const module = p.suite === 'play' ? await import('./benchmarks/hd/play.js') : await import('./benchmarks/hd/score.js')
            return module.measure(p)
          }, params)
          if (row.samples) {
            await writeFile(resolve(env.SAMPLES_DIR, name + '-samples.json'), JSON.stringify(row.samples))
            delete row.samples
          }
          console.log(JSON.stringify({ name, round, bitmap: !!config.bitmap, ...row }))
        }
      } finally { await page.close() }
    }
  }
} finally {
  fixtures?.close()
  await browser.close()
}
