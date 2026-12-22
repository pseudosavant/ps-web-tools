// Local detector experiment. No camera, application state, pairing or external requests.
// Run from meet with the private paths documented in framing20.md.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join, relative, resolve, isAbsolute } from 'node:path'

const { LAB, HD, CHROME_PATH, PLAYWRIGHT_PATH } = process.env
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
const model = await readFile(join(LAB, 'detect.onnx'))
assert.equal(createHash('sha256').update(model).digest('hex'),
  'ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0')
// Only aggregate scores belong in the repo. Never save detection coordinates here.
const labPath = relative(fileURLToPath(new URL('../../../',import.meta.url)),resolve(LAB))
assert.ok(isAbsolute(labPath) || labPath.startsWith('..\\') || labPath.startsWith('../'))
const dist = join(LAB,'node_modules/onnxruntime-web/dist')
const files = ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']
const home = 'http://127.0.0.1:4173/'
const count = process.argv.includes('--quick') ? 2 : 14

// A fixed 448 × 252 decode is the common starting point for every scale.
// Keep just one pair of clips in memory.
function decode(index) {
  const w = 448, h = 252
  const frames = execFileSync('ffmpeg',['-nostdin','-v','error','-threads','1','-i',
    join(HD,'round15/data',index+'.mp4'),'-an','-filter_threads','1','-vf',
    'select=not(mod(n\\,6)),scale=448:252:flags=bilinear',
    '-fps_mode','passthrough','-pix_fmt','rgba','-f','rawvideo','-'],
    { maxBuffer: 32*1024*1024, windowsHide: true })
  assert.equal(frames.length, w*h*4*50)
  return frames
}

// Run a single-threaded WASM detector and decode its three score maps.
// The output convention is the OpenCV FaceDetectorYN interface.
async function evaluate(widths) {
  ort.env.wasm.numThreads = 1
  ort.env.wasm.wasmPaths = location.origin+'/'
  const model = await (await fetch('model')).arrayBuffer()
  const start = performance.now()
  const session = await ort.InferenceSession.create(model,{ executionProviders: ['wasm'] })
  const init = performance.now()-start
  const image = new OffscreenCanvas(448,252)
  const ctx = image.getContext('2d', {willReadFrequently:true})
  const scratch = new OffscreenCanvas(448,256)
  const draw = scratch.getContext('2d', {willReadFrequently:true})
  const frames = [new Uint8ClampedArray(await (await fetch('a')).arrayBuffer()),
    new Uint8ClampedArray(await (await fetch('b')).arrayBuffer())]
  function overlap(a,b) {
    const common = Math.max(0, Math.min(a.r,b.r)-Math.max(a.l,b.l)) *
                   Math.max(0, Math.min(a.b,b.b)-Math.max(a.t,b.t))
    return common / ((a.r-a.l)*(a.b-a.t)+(b.r-b.l)*(b.b-b.t)-common)
  }
  const output = {}
  for (const w of widths) {
    const h = w*9/16, padded = Math.ceil(h/32)*32, cells = w*padded
    const bgr = new Float32Array(cells*3)
    const input = new ort.Tensor('float32', bgr, [1,3,padded,w])
    async function detect() {
      const data = draw.getImageData(0,0,w,h).data
      for (let p=0; p<w*h; p++) {
        bgr[p] = data[4*p+2]
        bgr[p+cells] = data[4*p+1]
        bgr[p+2*cells] = data[4*p]
      }
      const out = await session.run({ input })
      const proposals = []
      for (const s of [8,16,32]) {
        const cls = out['cls_'+s].data, obj = out['obj_'+s].data
        const box = out['bbox_'+s].data, eyes = out['kps_'+s].data
        if (cls.length !== cells/(s*s)) throw Error('Bad stride')
        for (let i=0; i<cls.length; i++) {
          const score = Math.sqrt(Math.max(0,cls[i])*Math.max(0,obj[i]))
          if (score < .75) continue
          const x = i%(w/s), y = Math.floor(i/(w/s))
          const cx = x+box[i*4], cy = y+box[i*4+1]
          const dx = Math.exp(box[i*4+2])/2, dy = Math.exp(box[i*4+3])/2
          const pupil = (x+(eyes[i*10]+eyes[i*10+2])*.5)*s/w
          proposals.push({ score, l:(cx-dx)*s/w, r:(cx+dx)*s/w, t:(cy-dy)*s/h, b:(cy+dy)*s/h, x:pupil })
        }
      }
      const faces = []
      for (const f of proposals.sort((a,b)=>b.score-a.score)) {
        if (!faces.some(g=>overlap(f,g)>.3)) faces.push(f)
      }
      return faces
    }
    const stride = 448*252*4
    const traces = [[],[],[]]
    const elapsed = []
    const copy = (id,j)=>ctx.putImageData(new ImageData(frames[id].subarray(j*stride,(j+1)*stride),448,252),0,0)
    for (let j=0; j<6; j++) {
      copy(0,j)
      draw.drawImage(image,0,0,w,h)
      await detect()
    }
    for (let j=0; j<50; j++) {
      for (let n=0; n<2; n++) {
        copy(n,j)
        const t = performance.now()
        draw.drawImage(image,0,0,w,h)
        const found = await detect()
        elapsed.push(performance.now()-t)
        traces[n].push(found)
      }
      draw.fillStyle = 'black'
      draw.fillRect(0,0,w,padded)
      for (let n=0; n<2; n++) {
        copy(n,j)
        draw.drawImage(image,n*w/2,Math.floor(h/4),w/2,Math.floor(h/2))
      }
      traces[2].push(await detect())
    }
    output[w] = { traces, elapsed }
  }
  await session.release()
  return { init, output }
}

const browser = await chromium.launch({executablePath: CHROME_PATH || undefined,args:['--disable-gpu']})
try {
  const result = { browser:browser.version(), pairs:[] }
  const page = await browser.newPage({ serviceWorkers:'block' })
  let clips
  await page.route('**/*',route=>{
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const key = url.slice(home.length)
    if (!key) return route.fulfill({ body:'<!doctype html><script src="ort.wasm.min.js"></script>',contentType:'text/html' })
    if (files.includes(key)) return route.fulfill({ path:join(dist,key),contentType:key.endsWith('wasm')?'application/wasm':'text/javascript' })
    if (key==='model') return route.fulfill({ body:model })
    if (key==='a'||key==='b') return route.fulfill({ body:clips[key] })
    return route.abort()
  })
  await page.goto(home)
  for (let i=1; i<=count; i+=2) {
    clips = { a:decode(i), b:decode(i+1) }
    const widths = [160,224,320,448]
    if (i%4===3) widths.reverse()
    const run = await page.evaluate(evaluate,widths)
    result.pairs.push(run)
    console.log('Finished pair', (i+1)/2)
  }
  await writeFile(join(LAB, count===2 ? 'pilot.json' : 'run.json'),JSON.stringify(result))
} finally { await browser.close() }
