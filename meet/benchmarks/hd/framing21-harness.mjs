import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join, relative, isAbsolute, resolve } from 'node:path'
import { variants } from './framing21-kernels.mjs'

export const { HD, LAB, CHROME_PATH, PLAYWRIGHT_PATH }=process.env
const lab=relative(fileURLToPath(new URL('../../../',import.meta.url)),resolve(LAB))
assert.ok(isAbsolute(lab)||lab.startsWith('../')||lab.startsWith('..\\'))
export const quick=process.argv.includes('--quick')
export const home='http://127.0.0.1:4173/meet/benchmarks/hd/'
export const clips=i=>join(HD,'round15/data',i+'.mp4')
export const save=(name,value)=>writeFile(join(LAB,name+(quick?'-pilot':'')+'.json'),JSON.stringify(value))

export async function assets(files,ids) {
  for (const key of ids) {
    const suffix=variants[key].bits??''
    files.set(key+'.wasm',{body:await readFile(join(LAB,'framing'+key+'.wasm'))})
    files.set(key+'.bin',{body:await readFile(join(LAB,'framing'+suffix+'.bin'))})
  }
}

// The main benchmark allows WASM compilation for the detector sweep.
// The viewer uses the meeting's stricter script policy and an external worker.
function fixture(kernels) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'${kernels?" 'wasm-unsafe-eval'":""}; style-src 'self'; connect-src 'self' wss:; img-src 'self' blob:; media-src 'self' blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">
    <link rel="stylesheet" href="fixture.css"></head><body>
    <div class="tile"><video muted playsinline></video></div><video id="source" muted playsinline></video></body></html>`
}

export async function inBrowser(kernels,run) {
  const {chromium}=createRequire(import.meta.url)(PLAYWRIGHT_PATH||'playwright')
  const browser=await chromium.launch({executablePath:CHROME_PATH||undefined,args:kernels?['--disable-gpu']:[]})
  try {
    const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1280,height:900}})
    const files=new Map()
    files.set('fixture.html',{body:fixture(kernels),contentType:'text/html'})
    files.set('fixture.css',{contentType:'text/css',body:`
      .tile video { width:420px; height:420px; object-fit:cover; object-position:center }
      .tile.tile-full-frame video { object-fit:contain }
      #source { width:128px; height:72px }`})
    await context.route('**/*',route=>{
      const url=route.request().url()
      if (!url.startsWith(home)) return route.abort()
      const key=url.slice(home.length)
      if (files.has(key)) return route.fulfill(files.get(key))
      if (key==='framing20.js' || /^framing21(?:-(?:demo|viewer|worker|network|planes))?\.(?:html|js|css)$/.test(key)) {
        const format={html:'text/html',js:'text/javascript',css:'text/css'}
        return route.fulfill({path:fileURLToPath(new URL(key,import.meta.url)),contentType:format[key.split('.').pop()]})
      }
      return route.abort()
    })
    const page=await context.newPage()
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    page.on('console',message=>{
      if (message.type()==='error' && !message.text().includes('ERR_FAILED')) errors.push(message.text().slice(0,200))
    })
    await page.goto(home+'fixture.html')
    const result=await run({browser,context,page,files,version:browser.version()})
    assert.deepEqual(errors,[])
    return result
  } finally {
    await browser.close()
  }
}
