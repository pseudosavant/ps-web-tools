import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { LAB, home, inBrowser, clips, assets } from './framing21-harness.mjs'

// Load the actual meeting shell and CallView locally. Exclude signaling,
// app startup and service worker registration from this playback check.
async function shell(page,files) {
  const root=new URL('../../',home).href
  const local=name=>fileURLToPath(new URL('../../'+name,import.meta.url))
  const html=(await readFile(local('index.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')
    .replace(/<link\b[^>]*>/gi,tag=>tag.includes('rel="stylesheet"')?tag:'')
  await page.route(root+'**',route=>{
    const key=route.request().url().slice(root.length)
    if (!key) return route.fulfill({contentType:'text/html',body:html})
    if (/^(?:call-view|i18n|camera-playback|chat-markdown)\.js$/.test(key) || /^[a-z-]+\.css$/.test(key)) {
      return route.fulfill({path:local(key),contentType:key.endsWith('css')?'text/css':'text/javascript'})
    }
    return route.fallback()
  })
  await assets(files,['both'])
  files.set('call.mp4',{path:clips(14),contentType:'video/mp4'})
  await page.setViewportSize({width:390,height:844})
  await page.goto(root)
  return page.evaluate(async ()=>{
    const {CallView}=await import('./call-view.js')
    const {createViewer}=await import('./benchmarks/hd/framing21-viewer.js')
    const bytes=async key=>(await fetch('./benchmarks/hd/'+key)).arrayBuffer()
    const source=document.createElement('video')
    const recording=new Blob([await bytes('call.mp4')],{type:'video/mp4'})
    source.src=URL.createObjectURL(recording)
    source.muted=source.playsInline=true
    await source.play()
    const stream=source.captureStream()
    document.querySelector('#entry').hidden=true
    document.querySelector('#call').hidden=false
    document.body.classList.add('is-in-call')
    const session={selfPeerId:'local',participants:[{peerId:'sample',name:'Sample'}]}
    const media={remote:new Map([['sample',{camera:{stream}}]]),speaking:new Set()}
    const draw=()=>call.renderTiles(session,media)
    const call=new CallView({onPin:draw})
    draw()
    const element=document.querySelector('#stage .tile')
    const video=element.querySelector('video')
    const deadline=new Promise((_,reject)=>setTimeout(()=>reject(Error('Meeting playback timeout')),5000))
    await Promise.race([video.play(),deadline])
    await Promise.race([new Promise(resolve=>video.requestVideoFrameCallback(resolve)),deadline])
    await new Promise(resolve=>requestAnimationFrame(resolve))
    let samples=0,stops=0
    const viewer=createViewer({input:'stage',load:async()=>({binary:await bytes('both.wasm'),weights:await bytes('both.bin')}),
      measure:()=>samples++,stopped:()=>stops++})
    const ok=viewer.follow({element,video,self:false,kind:'camera'})
    const size=[video.clientWidth,video.clientHeight]
    if (!ok) throw Error('Ineligible meeting tile '+size.join(' × '))
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
    await wait(2300)
    draw()
    await wait(2700)
    const panned=Boolean(video.style.objectPosition) && Math.abs(parseFloat(video.style.objectPosition)-50)>3
    element.querySelector('.tile-fit').click()
    await wait(100)
    const restored=stops===1 && !video.style.objectPosition && getComputedStyle(video).objectFit==='contain'
    const alive=!video.paused && video.srcObject===stream && stream.active
    viewer.stop()
    source.pause()
    URL.revokeObjectURL(source.src)
    return {size,samples,panned,restored,alive}
  })
}

await inBrowser(false,async ({page,files})=>{
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto(home+'framing21.html')
  const byId=id=>page.locator('#'+id)
  const travel=async id=>Number((await byId(id+'Travel').textContent()).match(/[\d.]+/)[0])
  const choose=async scene=>page.locator('[data-scene="'+scene+'"]').click()
  for(const [width,height] of [[1280,900],[390,844],[320,620]]) {
    await page.setViewportSize({width,height})
    await page.emulateMedia({colorScheme:width===320?'dark':'light'})
    await choose('move')
    await byId('compare').selectOption('fixed')
    await byId('shape').selectOption('square')
    assert.equal(await travel('base'),0)
    assert.equal(await travel('new'),9)
    assert.equal(await byId('play').textContent(),'Replay')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await page.evaluate(()=>scrollTo(0,0))
    await page.screenshot({path:join(LAB,'framing-'+width+'.png'),fullPage:true})
    for(const scene of ['lean','talk','pair']) {
      await choose(scene)
      assert.equal(await travel('new'),0)
    }
    await choose('move')
    await byId('compare').selectOption('instant')
    assert.equal(await travel('base'),15)
    await byId('compare').selectOption('prior')
    assert.ok(await travel('base')>9)
    await byId('shape').selectOption('wide')
    assert.ok(await travel('new')<9)
    await byId('shape').selectOption('full')
    assert.equal(await travel('new'),0)
    await byId('shape').selectOption('square')
    await byId('time').press('Home')
    assert.equal(await travel('new'),0)
    await byId('time').press('End')
    assert.equal(await travel('new'),9)
    await byId('offset').press('Home')
    assert.equal(await travel('new'),9)
    await byId('offset').evaluate(input=>{input.value=15;input.dispatchEvent(new Event('input'))})
  }
  await page.emulateMedia({reducedMotion:'no-preference'})
  await choose('move')
  await page.waitForFunction(()=>document.querySelector('#play').textContent==='Pause')
  await byId('play').click()
  assert.equal(await byId('play').textContent(),'Play')
  console.log('Framing demo controls and geometry passed at 1280, 390 and 320 pixels')
  const result=await shell(page,files)
  console.log('Meeting tile',JSON.stringify(result))
  assert.ok(result.samples>=4 && result.panned && result.restored && result.alive)
})
