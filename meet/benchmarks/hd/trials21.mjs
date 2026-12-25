// Variants are local to the benchmark's intercepted browser requests.
// Read the same immutable control even after the release changes.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {change} from './profile18.mjs'
import {fuse21} from './fuse21.mjs'
import {color21} from './color21.mjs'
import {projected} from './project21.mjs'
import {gl21} from './gl21.mjs'
import {input21} from './input21.mjs'
import {arena21} from './arena21.mjs'
import {fronts21} from './front21.mjs'
import {matrix21,matrixChoices} from './matrix21.mjs'
import {depth21} from './depth21.mjs'
import {trials23} from './trials23.mjs'
import {trials22} from './trials22.mjs'
import {fit27,readMasks27,search27} from './mask27.mjs'
import {packed34} from './packed34.mjs'

const base = process.env.STUDY34 === '1' ? '76451222cb87f853eba3ae52c553d45b8b80eacf' :
  process.env.STUDY33 === '1' ? 'f6e5c66f550df7275a05fa0d22f69b05d5628439' :
  'b671fbf8d15fb011d8e19e71c3b28ec542d59d89'
const root = fileURLToPath(new URL('../../',import.meta.url))
const originals = new Map()
export function pinned(name) {
  assert.match(name,/^[\w-]+\.js$/)
  if(!originals.has(name)) originals.set(name, execFileSync('git',['show',base+':meet/'+name],{cwd:root,encoding:'utf8'}))
  return originals.get(name)
}

const files=['webgpu','xl','integer','kernel','history-wg','detail','packed','network','history','webgl'].map(x=>'longpipe-'+x+'.js')
export function trial21(variant,profile='') {
  const trial = new Map(files.map(f=>[f,pinned(f)]))
  const replace=(file,key,value)=>trial.set(file,change(trial.get(file),key,value))
  const render=(key,value)=>replace('longpipe-webgpu.js',key,value)
  const ints=(key,value)=>replace('longpipe-integer.js',key,value)
  const xl=(key,value)=>replace('longpipe-xl.js',key,value)
  const variants=new Set(variant.split('+'))
  const use=name=>variants.delete(name)
  use('stock')
  if (process.env.STUDY27 === '1') {
    // Freeze the kernels before enabling any of the tested shortcuts.
    const file='longpipe-webgpu.js'
    for (const f of files) trial.set(f, (f===file || f==='longpipe-integer.js')
      ? execFileSync('git',['show','2158ad4:meet/'+f],{cwd:root,encoding:'utf8'})
      : readFileSync(root+f,'utf8').replaceAll('\r\n','\n'))
    for (const name of ['fit','fitMean','fitDC','fitDW','fitDot']) {
      if (use(name)) trial.set('longpipe-integer.js',fit27(trial.get('longpipe-integer.js'),name))
    }
    for (const name of ['searchRow','searchMean','searchSum','searchDot','searchDepth']) {
      if (use(name)) trial.set('longpipe-integer.js',search27(trial.get('longpipe-integer.js'),name))
    }
    if (use('mask27')) render('(grid === 640 || grid === 1024)', 'grid <= 1024')
    if (process.env.STORED27 === '1') trial.set(file,readMasks27(trial.get(file)))
  }
  if (process.env.STUDY24 === '1') {
    // Pin both sides of these shader-only trials to the same 0.5.0 graph.
    const name = 'longpipe-webgpu.js'
    trial.set(name, execFileSync('git', ['show', '783b61c:meet/' + name], { cwd: root, encoding: 'utf8' }))
    for (const f of files.filter(f => f !== name)) trial.set(f, readFileSync(root + f, 'utf8').replaceAll('\r\n','\n'))
    if (use('mask8')) {
      render('texture(width, height).createView()', "texture(width, height, 'rgba8unorm').createView()")
      render('pipeline(shaders.matte)', "pipeline(shaders.matte, 'rgba8unorm')")
    }
    if (use('blur8')) {
      render('temp = texture(sw, sh)', "temp = texture(sw, sh, 'rgba8unorm')")
      render("pipeline(blur, 'rgba16float', { horizontal: 1 })", "pipeline(blur, 'rgba8unorm', { horizontal: 1 })")
    }
    if (use('center24')) render('taps[0].x * textureSampleLevel(src, linear, uv, 0.)',
      'taps[0].x * textureLoad(src, vec2u(p.xy), 0)')
  }
  if(process.env.STUDY23==='1')trials23(trial,variants)
  if(process.env.STUDY22==='1')trials22(trial,variants)
  for(const option of ['direct','direct3','direct5','paired3','paired','early']) if(use(option))
    trial.set('longpipe-integer.js',depth21(trial.get('longpipe-integer.js'),option))
  for(const option of ['adapter','front1','front2','front4','unroll']) if(use(option))
    trial.set('longpipe-integer.js',fronts21(trial.get('longpipe-integer.js'),option))
  for(const option of matrixChoices) if(use(option))
    trial.set('longpipe-integer.js',matrix21(trial.get('longpipe-integer.js'),option))
  for (const option of ['scalar','tile1','tile2','tile4','tile8','tall2','tall4']) if(use(option)) {
    const code = trial.get('longpipe-integer.js')
    const prev = code.slice(code.indexOf('function head('), code.indexOf('// Install before'))
    if (option==='scalar') {
      ints(prev,prev.replace('tensor(h, w, 4)','tensor(h, w, 1)').replace('dst:array<V>','dst:array<f16>')
        .replace('V(1./(1.+exp(-v)),0,0,0)','1./(1.+exp(-v))'))
    } else {
      const s=pinned('longpipe-xl.js')
      const head=s.slice(s.indexOf('function head('),s.indexOf('export function installIntegerKernels'))
      ints(prev,head.replace('function head(','function final21(')
        .replace('1 : 4, dx','1 : '+option.at(-1)+', dx')
        .replace('16 : 8','16 : '+(option.startsWith('tall')?16:8))+
        'function head(gpu,input,layer,rgb){ return final21(gpu,input,rgb,layer,false) }\n')
    }
    render('}, { historyWGSL }]','}, { historyWGSL, historyShader }]')
    render('installIntegerKernels, historyWGSL } })','installIntegerKernels, historyWGSL, historyShader } })')
  }
  for (const option of variants) if(option.startsWith('fuse') && use(option))
    trial.set('longpipe-integer.js',fuse21(trial.get('longpipe-integer.js'),option))
  for (const option of ['rgb3','rgB','rgb8','rgb10','rgb11','green']) if(use(option)) color21(trial,option)
  for (const option of variants) if(/^(pack|project)\d+$/.test(option)&&use(option))
    trial.set('longpipe-integer.js',projected(trial.get('longpipe-integer.js'),option))
  for (const option of ['arena','arenaEarly','arenaLate']) if(use(option)) arena21(trial,option)
  if(use('release')){
    assert.deepEqual([...variants].filter(v=>v!=='tiny'),[])
    for(const name of files)trial.set(name,readFileSync(root+name,'utf8').replaceAll('\r\n','\n'))
  }
  if(use('packed34')){
    assert.equal(process.env.STUDY34,'1')
    trial.set('longpipe-integer.js',packed34(pinned('longpipe-integer.js')))
  }
  if(use('tiny'))render('Math.max(settings.width, settings.height) >= 448','Math.max(settings.width, settings.height) >= 384')
  for(const option of ['mono','duo','dw','exp','reuse'])if(use(option)){
    const file='longpipe-network.js'
    trial.set(file,gl21(trial.get(file),option))
  }
  for(const option of ['blit','external','resize'])if(use(option))trial.set('longpipe-webgpu.js',input21(trial.get('longpipe-webgpu.js'),option))
  // VARIANTS
  assert.deepEqual([...variants],[])
  if(profile) {
    const split=profile==='layers'
    render("requiredFeatures: half ? ['shader-f16'] : []","requiredFeatures: ['timestamp-query',...(half ? ['shader-f16'] : [])]")
    render('const jobs = []', 'const trace21 = globalThis.meter21(device)\n  const jobs = []')
    const input=trial.get('longpipe-webgpu.js').match(/const input = gpu\??\.tensor\(height, width, [^\n]+/)[0]
    render(input,`
    gpu.mark21 = name => {
      const s = gpu.batchState
      if (s.pass && (! ${split} || gpu.stage21 === name)) return
      const encoder = gpu.batchEncoder()
      gpu.stage21 = name
      s.pass = encoder.beginComputePass({timestampWrites:trace21.pass(name)})
    }
    ${input}`)
    render('const pass = gpu.computePass()',`gpu.mark21('inference')
          const pass = gpu.computePass()`)
    render('const pass = encoder.beginRenderPass({',`
      const name=program===refine?'history':program===finish?'composite':program===across?'horizontal':
        program===down || program===quiet?'vertical':'isolate'
      const pass = encoder.beginRenderPass({timestampWrites:trace21.pass(name),`)
    render('async sync() {','async gauges() {return trace21.collect()},\n      async sync() {')
    if (trial.get('longpipe-webgpu.js').includes('let imported')) {
      render('let imported', "trace21.begin('upload')\n        let imported")
      render("const name=program===refine?", "const name=program===convert?'conversion':program===refine?")
    } else render('device.queue.copyExternalImageToTexture({ source: frame }',"trace21.begin('upload')\n        device.queue.copyExternalImageToTexture({ source: frame }")
    const submit=trial.get('longpipe-webgpu.js').includes('} else gpu.batch(') ? 'if (imageOnly) {\n          const encoder' : 'gpu.batch(() => {'
    render(submit,"trace21.begin('submit')\n        "+submit)
    render('const output = canvas.transferToImageBitmap()', "trace21.begin('present')\n        const output = canvas.transferToImageBitmap()\n        trace21.begin()")
    if(split) {
      // A new pass only at stage boundaries. Keep all resource bindings and
      // dispatches intact. Reacquire the pass after ending the last one.
      for(const file of ['longpipe-integer.js','longpipe-xl.js']) {
        let layer
        const code=trial.get(file).replace(/function (\w+)\(|kernel\(gpu, `/g,(match,name)=>{
          if(name){layer=name;return match}
          let label=JSON.stringify(layer)
          if(layer==='pointwise')label="expand?'expand':'project'"
          if(layer==='head' && file==='longpipe-xl.js')label="intermediate?'mid':'head'"
          if(layer==='decoder')label="high?'merge':'decode'"
          return 'kernel(gpu, `//stage21 ${'+label+'}\\n'
        })
        trial.set(file,code)
      }
      ints('    pass.setPipeline(pipeline)',`    if(gpu.mark21 && source.startsWith('//stage21 ')) {
      gpu.mark21(source.split('\\n',1)[0].slice(10))
      pass=gpu.computePass()
    }
    pass.setPipeline(pipeline)`)
    }
  }
  return trial
}
