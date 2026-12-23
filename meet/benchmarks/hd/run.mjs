// Isolated research runner. There is no lab endpoint in the meeting app.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { experiments, loadExperiment, videoExperiment } from './experiments.mjs'
import {beta17,files18,pairedRelease18,pin18} from './source18.mjs'
import {send18,sendModes18} from './send18.mjs'
import {rescue18,rescueModes18,rescueVideo18} from './rescue18.mjs'
import {flow18,flowModes18,flowVideo18} from './flow18.mjs'
import {xlOptions18,xlTrial18,xlKernel18,xlRenderer18} from './xl18.mjs'
import {coarseShape18,coarseKernel18,coarseTrial18} from './coarse18.mjs'
import {settings18,override18,trialSettings18} from './trial18.mjs'
import {codecOptions18,setupCodec18} from './codec18.mjs'
import {freshOptions,installFresh18} from './fresh18.mjs'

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
  // Match the release receiver study in a separate, marked picture test.
  ...Object.fromEntries(['Default','H264','VP9'].map(codec => ['picture21'+codec, {
    original:true, hd:true, backend:'webgpu', detail:'xl-webgpu', fixedSize:{w:1024,h:640},
    h264:codec==='H264', vp918:codec==='VP9'
  }])),
  ...Object.fromEntries(['Profile','Lower','Noise','High','Adaptive'].map(name => ['picture23'+name, {
    original:true, hd:true, backend:'webgpu', detail:'xl-webgpu', fixedSize:{w:1024,h:640},
    h264:true, profile23:true, denoise:name==='Noise', live:name==='Adaptive',
    bitrate22:name==='Lower'?2000:name==='High'?5000:3500
  }])),
  ...Object.fromEntries(['Fix','FixNoise','XL','Light'].map(name => ['picture23'+name, {
    original:true, hd:true, backend:'webgpu', detail:'xl-webgpu',
    fixedSize:name==='XL'?{w:1280,h:768}:{w:1024,h:640},
    h264:true, profile23:true, denoise:name==='FixNoise', seed23:name==='Light'?1800:2200
  }])),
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
const fresh = await freshOptions(env)
const codec = codecOptions18(env,fresh)
const cases = (env.CASES || 'beta,canvas,direct,hd').split(',')
const ms = Number(env.DURATION_MS || 5000)
const runs = Number(env.RUNS || 1)
const live = ['play','call'].includes(suite)
assert.ok(live || ['quality','motion','optics','mask','cost','video','burst'].includes(suite))
const assets = new Map()
const measure18 = trialSettings18(env,assets)
for (const key of cases) {
  const [base,refine,level] = key.split('~')
  const fit = videoExperiment(base)
  let flags16 = key.split('~')[4] || (measure18?'control':undefined)
  if(fit) flags16=xlOptions18(fit,coarseShape18(fit,flags16))
  if (flags16 && fit) {
    const keys=flags16.split('+')
    if(keys.includes('matrix18')) {
      fit.matrix18=true
      keys.splice(keys.indexOf('matrix18'),1)
      flags16=keys.join('+')
      assert.ok(!keys.includes('release18') && (live || keys.includes('activated18') || keys.includes('glParity18')))
    }
    const wire=keys.filter(k=>['avc18','vp918','hint18'].includes(k))
    if(wire.length) {
      assert.ok(suite==='call' && new Set(wire).size===wire.length)
      assert.ok(!wire.includes('vp918') || (!wire.includes('avc18') && env.PREFER_H264!=='1'))
      fit.wire18=wire
      for(const k of wire)keys.splice(keys.indexOf(k),1)
      flags16=keys.join('+')
    }
    if(keys.includes('bankTrial18')) {
      assert.ok(fit.shape[0]===448 && (live || measure18) && keys.every(k=>['bankTrial18','glParity18'].includes(k)))
      keys[keys.indexOf('bankTrial18')]='release18'
      fit.bankTrial18=true
    }
    if(keys.includes('release18')) {
      if(keys.includes('glParity18')) {
        assert.ok(measure18 && env.STUDY18==='rgb' && !keys.includes('shipped') && env.OPTICS18!=='1')
        keys.splice(keys.indexOf('glParity18'),1)
        fit.warmParity18=true
      }
      assert.ok(!fit.xl18 && !fit.coarse18 && keys.every(k=>['release18','shipped','activated18','qTrace18'].includes(k)))
      fit.release18=true
      keys.splice(keys.indexOf('release18'),1)
      flags16=keys.join('+')
    }
    const delivery=keys.filter(k=>sendModes18.includes(k))
    if(delivery.length) {
      assert.equal(suite,'call')
      assert.equal(delivery.length,1)
      assert.ok(!keys.includes('qTrace18') && !keys.includes('qPresent18'))
      fit.send18=delivery[0]
    }
    const cadence=keys.filter(k=>flowModes18.includes(k))
    if(cadence.length) {
      assert.equal(cadence.length,1)
      assert.ok(fit.xl18 && fit.xl18!=='xlFloat18' && !keys.includes('wgStage18') &&
        (suite==='video' || live || measure18 && env.STUDY18==='speed'))
      fit.flow18=cadence[0]
      if(fit.flow18==='flowProbe18')assert.equal(suite,'video')
    }
    const rescue=keys.filter(k=>rescueModes18.includes(k))
    if(rescue.length) {
      assert.ok(rescue.length===1 && !cadence.length && !delivery.length && fit.xl18 && fit.xl18!=='xlFloat18' &&
        !keys.includes('wgStage18') && (suite==='video' || live || measure18 && env.STUDY18==='speed'))
      fit.rescue18=rescue[0]
    }
    if(delivery.length || cadence.length || rescue.length) {
      flags16=keys.filter(k=>!cadence.includes(k) && !delivery.includes(k) && !rescue.includes(k)).join('+')
    }
    fit.study16 = await settings18(flags16 || 'control',env.LAB)
    if(fit.send18)assert.ok(!fit.study16.delivery)
    if(fit.study16.queue18) assert.equal(suite,'call')
    if(fit.study16.gl18 || fit.study16.blur18 || fit.study16.ingest18 || measure18)assert.ok(live || suite==='burst','Renderer variants require the protected camera worker')
    if (fit.study16.gpu) {
      if(measure18 || fit.study16.wg18)assert.ok(base.endsWith('_streamHold'),'Optimized WebGPU uses the streamHold history')
      fit.webgpu=true
      fit.verifyInteger=fit.xl18!=='xlFloat18'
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
  const xl=!live && suite!=='burst' && options[cases[0]].xl18
  if(!live && suite!=='burst')assert.ok(cases.every(k=>options[k].xl18===xl),'Separate XL backends in a video replay')
  const pinned18=env.SOURCE18==='17' && !options[cases[0]].release18
  if(!live && suite!=='burst')assert.ok(cases.every(k=>options[k].release18===options[cases[0]].release18),'Separate release and control video replays')
  const alpha=!live && suite!=='burst' && options[cases[0]].study16?.alpha
  const layout=!live && suite!=='burst' && options[cases[0]].study16?.layout
  if(!live && suite!=='burst') assert.ok(cases.every(k=>options[k].study16?.alpha===alpha),
    'Separate quality replay by final mask storage')
  if(!live && suite!=='burst') assert.ok(cases.every(k=>options[k].study16?.layout===layout),
    'Separate quality replay by texture layout')
  async function renderSource(path,item) {
    const code=pinned18 && files18.includes(item)?beta17(item):await readFile(path,'utf8')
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
    if(suite==='video' && item==='benchmarks/hd/video.js' && options[cases[0]].rescue18) {
      return route.fulfill({contentType:'application/javascript',body:rescueVideo18(await readFile(path,'utf8'))})
    }
    if(suite==='video' && item==='benchmarks/hd/video.js' && ['flowProbe18','flowDelay18','flowDelaySafe18'].includes(options[cases[0]].flow18)) {
      return route.fulfill({contentType:'application/javascript',body:flowVideo18(await readFile(path,'utf8'))})
    }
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
      if(xl)return route.fulfill({contentType:'application/javascript',body:await xlKernel18(xl)})
      const mode=options[cases[0]].study16.gpu
      assert.ok(cases.every(k=>options[k].study16?.gpu===mode))
      const kernels=options[cases[0]].study16.kernels18
      assert.ok(cases.every(k=>options[k].study16.kernels18===kernels),'Separate kernel configurations for quality tests')
      const {packed16}=await import('./trial16.mjs')
      const {kernel18,baseline18}=await import('./kernel18.mjs')
      let body=kernels?kernel18(await baseline18(),kernels):pinned18 && mode==='shipped'?beta17(item):await packed16(mode)
      if(cases.some(k=>options[k].coarse18)) body=coarseKernel18(body)
      return route.fulfill({contentType:'application/javascript',body})
    }
    if (item === 'longpipe-webgpu.js' && !live && suite!=='burst' && cases.some(k => options[k].webgpu)) {
      // Instrument the actual WebGPU compositor only inside this private lab.
      const { instrumentGPU } = await import('./wg-lab.mjs')
      let body = instrumentGPU(await renderSource(path,item), suite)
      if(xl) {
        const flow=options[cases[0]].flow18
        assert.ok(cases.every(k=>options[k].flow18===flow),'Separate motion policies for quality tests')
        const rescue=options[cases[0]].rescue18
        assert.ok(cases.every(k=>options[k].rescue18===rescue),'Separate secondary model policies')
        body=rescue18(flow18(xlRenderer18(body,xl),flow),rescue)
      }
      if(cases.some(k=>options[k].study16?.wg18)) {
        assert.ok(cases.every(k=>options[k].study16?.wg18),'Keep all staged WebGPU replays together')
        const {wgStage18}=await import('./wgstage18.mjs')
        body=wgStage18(body)
      }
      return route.fulfill({contentType:'application/javascript',body})
    }
    if(!live && suite!=='burst' && ['benchmarks/hd/correction17.js','benchmarks/hd/renderer.js'].includes(item)
        && cases.some(k=>options[k].study16?.correction?.temporal18)) {
      assert.ok(!layout,'Temporal replay uses the original history layout')
      const {temporalReplay18}=await import('./temporal18.mjs')
      return route.fulfill({contentType:'application/javascript',body:temporalReplay18(item,await readFile(path,'utf8'))})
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
    if(pinned18 && files18.includes(item) && !live && suite!=='burst') {
      return route.fulfill({contentType:'application/javascript',body:beta17(item)})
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
      if (env.BITRATE22 && name.startsWith('picture21') && !config.h264) {
        // Match the measured H.264 payload by lowering the VP8 and VP9 caps.
        config.bitrate22 = Number(env.BITRATE22)
        if (!(config.bitrate22 >= 100 && config.bitrate22 <= 3500)) throw Error('Invalid comparison bitrate')
      }
      trial = codec ? new Map() : undefined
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
          if(config.study16.gpu==='shipped' || !config.study16.gpu)pin18(trial,config)
          if(config.bankTrial18) {
            const {smallNetwork18,smallRenderer18}=await import('./gl18-small.mjs')
            const gl='longpipe-webgl.js',network='longpipe-network.js'
            trial.set(gl,smallRenderer18(await readFile(resolve(dir,gl),'utf8')))
            trial.set(network,smallNetwork18(await readFile(resolve(dir,network),'utf8')))
          }
          const {override17}=await import('./trial17.mjs')
          await override17(trial,config.study16,dir)
          await override18(trial,config.study16,dir,measure18)
          if(config.coarse18)await coarseTrial18(trial,dir,config)
          if(config.xl18)await xlTrial18(trial,dir,config)
          if(config.matrix18) {
            const {variant,verifiedVariant}=await import('./gl18-final.mjs')
            assert.ok(!config.webgpu && !config.coarse18 && [640,1024,1280].includes(config.shape[0]))
            const file='longpipe-network.js'
            const render=live?variant:verifiedVariant
            trial.set(file,render(trial.get(file)??beta17(file)))
          }
          pairedRelease18(trial,config)
          if(config.warmParity18) {
            const {installParity18}=await import('./gl18.mjs')
            await installParity18(trial,dir)
          }
          if(config.send18)await send18(trial,dir,config.send18,config.webgpu)
          if(config.flow18 || config.rescue18) {
            const shader='longpipe-webgpu.js'
            trial.set(shader,rescue18(flow18(trial.get(shader),config.flow18),config.rescue18))
          }
        }
        const [w,h] = config.shape
        config = { original:true, measure18, fixedSize:{w,h}, hd:env.HD_OUTPUT==='1', h264:env.PREFER_H264==='1'||config.wire18?.includes('avc18'),
          vp918:config.wire18?.includes('vp918'),motionHint:config.wire18?.includes('hint18'),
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
          const receiver = codec ? context : await browser.newContext({ serviceWorkers: 'block' })
          let peer
          try {
            if(!codec)await receiver.route('**/*', async route => route.request().url() === home
              ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : route.abort())
            peer = await receiver.newPage()
            await peer.goto(home)
            if(fresh)await peer.evaluate(installFresh18,fresh)
            const quality=codec && await setupCodec18({page,peer,trial,dir,config,options:codec})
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
                window.fresh18?.sample(video,data)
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
              window.fresh18?.cut(performance.now(),q)
              const delays=window.playoutDelays.splice(0).sort((a,b)=>a-b)
              return { decode:stats?.totalDecodeTime,jitter:stats?.jitterBufferDelay,emitted:stats?.jitterBufferEmittedCount,
                decoder:stats?.decoderImplementation,receivedDrop:stats?.framesDropped,freezes:stats?.freezeCount,
                powerDecode:stats?.powerEfficientDecoder,
                dropped:q.droppedVideoFrames,latency:delays.length?[.5,.95].map(q=>delays[Math.floor(q*delays.length)]):undefined,
                count: stats?.framesDecoded || 0, width: stats?.frameWidth, height: stats?.frameHeight,
                played: q.totalVideoFrames - q.droppedVideoFrames,
                gap95:intervals[Math.floor(intervals.length*.95)], stalls:intervals.filter(v=>v>=100).length,
                shown: sizes.length, minHeight: sizes.length ? Math.min(...sizes) : null, time: performance.now() }
            }))
            const row = await page.evaluate(async p => (await import('./benchmarks/hd/play.js')).measure(p), params)
            if(quality)row.codec18=await quality()
            if(fresh)row.fresh18=await peer.evaluate(()=>window.fresh18.report())
            if(env.MONITOR18==='1')console.log(JSON.stringify({ended18:Date.now(),name,round}))
            console.log(JSON.stringify({ name, round, bitmap: !!config.bitmap, ...row }))
          } finally {
            if(codec)await peer?.close()
            else await receiver.close()
          }
        } else {
          const row = await page.evaluate(async p => {
            if (p.suite === 'optics') return (await import('./benchmarks/hd/optics.js')).measure(p)
            if (p.suite === 'burst' && p.config.measure18?.rgb) return (await import('./benchmarks/hd/rgb18.js')).measure(p)
            if (p.suite === 'burst' && p.config.measure18) return (await import('./benchmarks/hd/timed18.js')).measure(p)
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
