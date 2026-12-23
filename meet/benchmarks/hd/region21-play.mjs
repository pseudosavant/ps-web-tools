import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from './receiver19.mjs'
import { change, modules, plan, source } from './region21-renderer.mjs'

// Use the real worker, image transport, encoder, local WebRTC connection,
// receiver, and playback counters. These substitutions exist in memory only.
export async function playback(base,layout,method='tile') {
  const opts=plan(method,base)
  assert.ok(['tile','panTile','base','shared','sharedPan','focus','pad','pan','wideTile','sharedWide'].includes(method))
  assert.ok(['cross','lease','same','local','threeTwo','tracked','trackedReveal'].includes(layout))
  if (layout==='threeTwo') assert.ok(opts.broad)
  const tracking=layout.startsWith('tracked')
  if (tracking) assert.ok(opts.pan)
  const files=modules(opts)
  if (tracking) {
    for (const name of ['framing21','framing21-viewer','framing21-network','framing21-worker','region21-follow']) {
      files.set(name+'.js',await readFile(new URL('./'+name+'.js',import.meta.url),'utf8'))
    }
    const encoded=async name=>(await readFile(resolve(process.env.HD,'round21framing',name))).toString('base64')
    const wasm=await encoded('framingboth.wasm'), bin=await encoded('framing.bin')
    // receiver19 permits only JavaScript routes. Supply both approved
    // fixtures in a virtual module that never lands on disk.
    files.set('region21-detector.js',`const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)).buffer
      export const load=async()=>({binary:bytes('${wasm}'),weights:bytes('${bin}')})`)
  }
  for (const key of ['background-models','background-effects','background-settings','longpipe-selection','video-quality']) {
    files.set(key+'.js',source(key+'.js'))
  }
  for (const key of ['region21.js','region21-stream.js']) files.set(key,await readFile(new URL('./'+key,import.meta.url),'utf8'))
  if (opts.pan) files.set('region21-stream.js',change(files.get('region21-stream.js'),'const allowPan = false','const allowPan = true'))
  if (opts.broad) files.set('region21-stream.js',change(files.get('region21-stream.js'),'const allowBroad = false','const allowBroad = true'))
  files.set('longpipe-effects.js',change(source('longpipe-effects.js'),
    'await exchange({ strength, finishBatch, size, warmup },',
    'await exchange({ strength, finishBatch, size, warmup, region21:globalThis.region21?.() },'))
  files.set('longpipe-worker.js',source('longpipe-worker.js').replaceAll('effect.render(source, data.strength, data.size)',
    'effect.render(source, data.strength, data.region21)'))
  const name='benchmarks/hd/receiver19.js'
  let code="import {sender21,receiver21} from '../../region21-stream.js'\n"+source(name)
  const edit=(a,b)=>{code=change(code,a,b)}
  edit('  const preview = document.createElement(\'video\')', `  const preview = document.createElement('video')
  const report21 = sender21(done,preview)`)
  edit('  preview.width = 480',`  preview.width = ${layout==='local' ? 480 : 270}
  preview.height = 270
  preview.style.objectFit = 'cover'`)
  edit('backend:effect?.backend ?? null,packedXL,...summary}', 'lease:report21(),backend:effect?.backend ?? null,packedXL,...summary}')
  edit('  let done, ack = false, changes = 0','  let done, lease21, ack = false, changes = 0')
  edit('    done = channel','    done = channel\n    lease21 = receiver21(channel,video)')
  edit('  pc.ontrack = ({track}) => { video.srcObject = new MediaStream([track]) }',
    '  pc.ontrack = ({streams}) => { video.srcObject = streams[0] }')
  edit('    await until(()=>done?.readyState===\'open\' && accepted', "    await until(()=>done?.readyState==='open' && lease21?.ready() && accepted")
  edit('box.height===width*9/16', 'box.height===1080')
  edit('      for (const [block,width] of order(reverse).entries()) {\n        video.width = width\n        video.height = width*9/16\n        await sleep(2000)',
    `      const layout=${JSON.stringify(layout)}
      const phases=layout==='cross' || layout==='trackedReveal' ? ['wide','square','square','wide'] :
        layout==='threeTwo' ? ['wide','threeTwo','threeTwo','wide'] :
        layout==='lease' ? ['square','silent','square','legacy'] :
        ['legacy','square','square','legacy']
      if(reverse) phases.splice(0,4,phases[1],phases[0],phases[3],phases[2])
      for (const [block,phase] of phases.entries()) {
        const width=phase==='wide' ? 1920 : phase==='threeTwo' ? 1620 : 1080
        video.width=width
        video.height=1080
        video.style.objectFit='cover'
        lease21.change(phase)
        await sleep(phase==='silent' ? 7100 : 4600)`)
  edit('rows.push({block,width,n,at:round(a.now-start),...interval(a,b,frames,opts,previous)})',
    'rows.push({block,width,n,phase,rtt:lease21.times(),at:round(a.now-start),...interval(a,b,frames,opts,previous)})')
  edit("      done.send('done')", "      lease21.stop()\n      done.send('done')")
  if (tracking) {
    code="import {track21} from '../../region21-follow.js'\n"+code
    edit('  let frames = [], callback','  let frames = [], callback, follow21')
    edit('    frames.push(data)','    follow21?.sample()\n    frames.push(data)')
    edit('        video.width=width',`        if (width!==1080 && follow21) {follow21.stop();follow21=undefined}
        video.width=width`)
    edit('        lease21.change(phase)',`        if (width===1080 && !follow21) follow21=await track21(video)
        lease21.change(phase)`)
    edit('        let a = await snapshot(width)','        follow21?.reset()\n        let a = await snapshot(width)')
    edit('rows.push({block,width,n,phase,','rows.push({block,width,n,phase,framing:follow21?.report(b.now-a.now),')
    edit('      lease21.stop()', '      follow21?.stop()\n      lease21.stop()')
  }
  files.set(name,code)
  return files
}

async function run() {
  const args=Object.fromEntries(process.argv.slice(2).map(item=>item.split('=')))
  const base=+(args.base||1024), layout=args.layout||'same', method=args.method||'tile'
  const tag=args.out||'play-'+base+'-'+layout
  assert.match(tag,/^[\w-]+$/)
  const env={...process.env,RECEIVER19:base===1024 ? 'xl1024':'xl',HEIGHT19:'1080',WINDOW19_MS:args.ms||'5000',
    WINDOWS19:'1',REVERSE19:args.reverse||'0',BLUR19:'low'}
  assert.ok(env.HD && env.TEST_CAMERA)
  assert.match(env.REVERSE19,/^[01]$/)
  if (layout==='lease') assert.equal(env.REVERSE19,'0','Check expiry only after a positive grant')
  assert.equal(resolve(env.TEST_CAMERA),resolve(env.HD,'round18','meeting.y4m'))
  if (layout.startsWith('tracked')) env.TEST_CAMERA=resolve(env.HD,'round21region','right.y4m')
  const files=await playback(base,layout,method)
  let result
  const log=console.log
  try {
    console.log=line=>{result=JSON.parse(line)}
    await main(env,'--local',files,method)
  } finally { console.log=log }
  const {rows,messages,saved,frames}=result.sender.lease
  assert.ok(frames>0 && messages.some(m=>m.center) && result.rows.every(row=>row.hd))
  if (layout==='local') assert.equal(saved,0)
  else {
    assert.ok(saved>0 && saved<frames)
    assert.ok(rows.some(row=>row.skip))
    assert.equal(rows.at(-1).skip,env.REVERSE19==='1')
  }
  await writeFile(resolve(env.HD,'round21region',tag+'.json'),JSON.stringify({...result,layout,base}),{flag:'wx'})
  console.log(JSON.stringify({tag,saved,frames,profiles:messages.length,transitionFrames:rows.length}))
  for (const {phase,displayedFps,decodedFps,stalls,decodeMs,rtt,framing} of result.rows)
    console.log(JSON.stringify({phase,displayedFps,decodedFps,stalls,decodeMs,rtt,framing}))
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await run()
