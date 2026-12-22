// Compare transfer of a protected canvas, a protected bitmap and a protected
// VideoFrame. The benchmark requires the recorded direct camera reader.
// Stop rather than changing paths while a timing trial is in progress.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'

export const sendModes18=['sendBitmap18','sendWorker18','sendCanvas18','sendClock18','sendAsync18',
  'sendWallCanvas18','sendWallWorker18','sendRelative18','sendWait18']

export async function send18(trial,dir,mode,webgpu) {
  assert.ok(sendModes18.includes(mode))
  const source=async file=>trial.get(file)??await readFile(resolve(dir,file),'utf8')
  const controller='background-effects.js'
  const raw=/Worker|Canvas/.test(mode)
  const now=/Wall|Clock|Wait/.test(mode)
  const local=now || mode==='sendRelative18'
  let body=await source(controller)
  function swap(from,to) {body=change(body,from,to)}
  swap('let outputTrack',`let writer18, pending18, stamp18=-1
  ${mode==='sendRelative18'?`let shift18
  function local18(at) {
    shift18 ??= performance.now()*1000-at
    return at+shift18
  }`:''}
  function next18(at) {
    return stamp18=Math.max(stamp18+1,Math.round(at))
  }
  async function write18(image,at) {
    const output18=new VideoFrame(image,{timestamp:next18(at),alpha:'discard'})
    try {await writer18.write(output18)}
    finally {output18.close()}
  }
  let outputTrack`)
  swap('outputTrack?.stop()',`if(writer18)void writer18.close().catch(()=>{})
    outputTrack?.stop()`)
  swap('outputTrack = frames.canvas.captureStream(frames.manual ? 0 : maxOutputFrameRate).getVideoTracks()[0]',
    `outputTrack = new MediaStreamTrackGenerator({kind:'video'})
      writer18 = outputTrack.writable.getWriter()`)
  swap('frames.present(firstFrame)\n    outputTrack.requestFrame?.()','await write18(firstFrame,'+(local?'performance.now()*1000':'0')+')')
  swap('if (!reader) return schedule()', "if (!reader) throw new Error('Expected a direct reader')")
  swap('return resumeVideo(rendering)',"throw new Error('Reader or renderer failed', {cause:error})")
  swap('function present(result, frameInterval) {\n    frames.present(result)\n    if (frames.manual) outputTrack.requestFrame()',
    'async function present(result, frameInterval, at) {\n    '+(mode==='sendWait18'?`
    const gap=stamp18/1e3+.85*frameInterval-performance.now()
    if(gap>1 && gap<=frameInterval)await new Promise(resolve=>setTimeout(resolve,gap))
    if(lifetime.aborted)return
    await write18(result,performance.now()*1e3)`:mode==='sendAsync18'?
      `if(pending18) await pending18
    pending18=write18(result,at)
    pending18.catch(error=>{if(!lifetime.aborted)fail(error)})`:'await write18(result,at)'))
  swap('rendering = false\n        if (!lifetime.aborted) present(result, frameInterval)',
    'rendering = false\n        if (!lifetime.aborted) await present(result, frameInterval,'+
      (now?'performance.now() * 1000':mode==='sendRelative18'?'local18(now*1000)':'now * 1000')+')')
  if(raw) {
    const gpu=webgpu?'longpipe-webgpu.js':'longpipe-webgl.js'
    const video="new VideoFrame(canvas, {timestamp:0,alpha:'discard'})"
    const converted=`(()=>{const picture=canvas.transferToImageBitmap()
          try {return new VideoFrame(picture,{timestamp:0,alpha:'discard'})}
          finally {picture.close()}})()`
    trial.set(gpu,change(await source(gpu),'canvas.transferToImageBitmap()',mode.includes('Canvas')?video:converted))
    const effect='longpipe-effects.js'
    trial.set(effect,change(await source(effect),
      'output?.width && output.height && output.width === pending.width && output.height === pending.height',
      'output instanceof VideoFrame && output.displayWidth === pending.width && output.displayHeight === pending.height'))
    swap('resize(frames.canvas, firstFrame.width, firstFrame.height)',
      'resize(frames.canvas, firstFrame.displayWidth, firstFrame.displayHeight)')
  }
  trial.set(controller,body)
}
