// Separate quality diagnostic. Both endpoints run in the same disposable
// lab browser context. Only the numeric report leaves the browser.
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {installFresh18} from './fresh18.mjs'

export function codecOptions18(env,fresh) {
  if(!env.CODEC18)return null
  if(env.CODEC18!=='1' || env.SUITE!=='call' || fresh?.mode!=='marker' || !env.LAB || !env.TEST_CAMERA ||
      resolve(env.TEST_CAMERA)!==resolve(env.LAB,'marked.y4m') || env.CASES?.split(',').includes('raw')) {
    throw Error('CODEC18=1 needs processed calls with FRESH18=marker and TEST_CAMERA in LAB/marked.y4m')
  }
  const stride=Number(env.CODEC18_STRIDE||5)
  if(!Number.isInteger(stride) || stride<2 || stride>15)throw Error('CODEC18_STRIDE must be 2 to 15')
  return {frames:fresh.frames,stride}
}

function replace(source,site,text) {
  if(source.split(site).length!==2)throw Error('Unexpected quality probe site '+site)
  return source.replace(site,()=>text)
}

// The existing marker reader owns the bit positions, parity and thresholds.
// Reuse just its decoder in an in-memory browser module.
export function decoderSource18() {
  const source=installFresh18.toString()
  const end=source.indexOf('  function analyze(')
  if(end<0 || !source.slice(0,end).includes('function decode(cells)'))throw Error('Unexpected marker implementation')
  return 'export '+source.slice(0,end)+'  return decode\n}\n'
}

export function codecPlay18(source) {
  source=replace(source,'player.srcObject = new MediaStream([effect.track])',
    `if (config.raw || !config.original || effect.track===camera || suite!=='call') throw Error('Processed calls only')
    player.srcObject = new MediaStream([effect.track])`)
  // A hidden preview can receive just one video callback per second.
  // Read a clone of the *processed* track. The receiver stays on the actual
  // video element. This probe must never feed timing comparisons.
  if(source.includes('window.codec18.start()'))throw Error('Duplicate codec probe')
  return replace(source,'await Promise.race([delay(ms), error])',
    `const clone = effect.track.clone()
    let reader, running
    try {
      reader = new MediaStreamTrackProcessor({track:clone, maxBufferSize:1}).readable.getReader()
      window.codec18.start()
      running = (async () => {
        while (true) {
          const {value,done} = await reader.read()
          if (done) break
          try {window.codec18.sample(value)}
          finally {value.close()}
        }
      })()
      await Promise.race([delay(ms),error,running.then(()=>{ throw Error('Processed track ended') })])
    } finally {
      try {await reader?.cancel(); await running}
      finally {clone.stop(); window.codec18.stop()}
    }`)
}

export async function setupCodec18({page,peer,trial,dir,config,options}) {
  if(!config.original || config.raw || !(trial instanceof Map) || page===peer ||
      page.context()!==peer.context() || page.url()!==peer.url() || new URL(page.url()).hostname!=='127.0.0.1') {
    throw Error('Expected two isolated lab pages and a processed preview')
  }
  const play='benchmarks/hd/play.js'
  trial.set(play,codecPlay18(trial.get(play)??await readFile(resolve(dir,play),'utf8')))
  trial.set('benchmarks/hd/codec18-decoder.js',decoderSource18())
  const shared={...options,name:'codec-'+randomUUID(),width:config.hd?1920:1280,height:config.hd?1080:720}
  const install=(target,role)=>target.evaluate(async opts=>{
    const {installCodec18}=await import('./benchmarks/hd/codec18.js')
    const {installFresh18}=await import('./benchmarks/hd/codec18-decoder.js')
    installCodec18(opts,installFresh18(opts))
  },{...shared,role})
  const close=()=>Promise.allSettled([page,peer].map(target=>target.evaluate(()=>{
    window.codec18?.close()
    delete window.codec18
  })))
  try {
    await install(peer,'receiver')
    await install(page,'preview')
  } catch(error) {
    await close()
    throw error
  }
  return async ()=>{
    try {return await peer.evaluate(()=>window.codec18.report())}
    finally {await close()}
  }
}
