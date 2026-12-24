// Replay identical I420 samples. The probe, verifier and detector are real.
// Use a fixed schedule to measure idle, moving and double-check samples.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
import { frameTrial } from './frame27.mjs'
const variant=process.env.FRAME27
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({executablePath: process.env.CHROME_PATH})
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const networks = new Map()
  const code = new Map(['prior','next'].map(name => {
    const file = 'framing-worker.js'
    const read = f=>name === 'prior' ? execFileSync('git',['show',(variant?'d8b8004':'a26d427')+':meet/'+f],{encoding:'utf8'}) : readFileSync(f,'utf8')
    const {worker,network}=frameTrial(read(file),read('framing-network.js'),name==='prior'?'release':variant||'release')
    networks.set(name+'-network',network)
    const source=worker.replace('./framing-network.js','./'+name+'-network')
    return [name,source.replace("import { schedule } from './framing-motion.js'", `
      function schedule() {
        return (at, probe, verify) => {
          if (at !== 1) probe()
          if (at !== 0) verify()
          return true
        }
      }` ).replace('const cpu = await detector(binary, weights)', `
        const cpu = await detector(binary, weights)
        const run = cpu.detect
        cpu.detect = (pixels, w, h) => {
          if (self.check) {
            let hash = 0
            const padded=pixels.length!==4*w*h
            for (let y=0;y<h;y++) {
              const offset=padded?4*((y+1)*(w+2)+1):4*y*w
              for(const p of pixels.subarray(offset,offset+w*4)) hash=Math.imul(31,hash)+p | 0
            }
            self.check.push(hash)
          }
          const result = run(pixels,w,h)
          if(self.check) self.check.push(JSON.stringify(result))
          return result
        }`).replace(/postMessage\(\{ type: 'view', view: (?:await )?sample\(data.frame, data.at, data.reset\) \}\)/, `
          self.check = data.check && []
          const t = performance.now()
          await sample(data.frame, data.at, data.reset)
          postMessage({type:'view', ms: performance.now()-t, digest:self.check})`)]
  }))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const path = url.slice(home.length)
    if (!path) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if(networks.has(path))return route.fulfill({contentType:'text/javascript',body:networks.get(path)})
    if (code.has(path)) return route.fulfill({contentType:'text/javascript',body:code.get(path)})
    if (['framing-network.js','vendor/framing/yunet.wasm','vendor/framing/yunet.bin'].includes(path)) return route.fulfill({path})
    return route.abort()
  })
  await page.goto(home)
  const result = await page.evaluate(async () => {
    const pair = ['prior','next'].map(name=>new Worker(name,{type:'module'}))
    const send = (worker,msg) => new Promise((resolve,reject) => {
      worker.onerror = e => reject(Error(e.message))
      worker.onmessage = e => e.data.type === 'stop' ? reject(Error('worker stopped')) : resolve(e.data)
      worker.postMessage(msg,msg.frame ? [msg.frame] : [])
    })
    const rows = []
    try {
      for (const w of pair) await send(w,{type:'setup',width:.5625,ratio:9/16,initial:.5})
      const bytes = new Uint8Array(1920*1080*1.5)
      for (let i=0;i<bytes.length;i++) bytes[i] = (i*127 ^ (i>>5) ^ (i>>11)) & 255
      for (const at of [0,1,2]) {
        const times = [[],[]]
        for (let i=-8;i<48;i++) {
          const check = i<0
          const original = new VideoFrame(bytes,{format:'I420',timestamp:(i+8)*33333,codedWidth:1920,codedHeight:1080})
          let first
          for (const slot of i%2 ? [1,0] : [0,1]) {
            const r = await send(pair[slot],{type:'sample',at,frame:original.clone(),check})
            if (check && first && String(first)!==String(r.digest)) throw Error('Detector pixels changed')
            first = r.digest
            if (!check) times[slot].push(r.ms)
          }
          original.close()
        }
        const wins = times[1].filter((v,i)=>v<times[0][i]).length
        rows.push({at,wins,ms:times.map(t=>t.sort((a,b)=>a-b)[24]),times})
      }
    } finally { pair.forEach(w=>w.terminate()) }
    return rows
  })
  assert.equal(result.length,3)
  console.log(JSON.stringify(result))
} finally { await browser.close() }
