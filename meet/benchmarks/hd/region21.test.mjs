import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { middleOnly, bandWidth, trackedBand, broadBand, regionPolicy, leaseMs, settleMs, refreshMs, transition } from './region21.js'
import { modules, plan } from './region21-renderer.mjs'
import { sender21, receiver21 } from './region21-stream.js'
import * as lib from '../../vendor/background-effects/longpipe/model.js'
import { unpackWeights } from '../../longpipe-packed.js'

const square = { kind: 'camera', live: true, fit: 'cover', width: 400, height: 400,
  videoWidth: 1920, videoHeight: 1080 }
const target = { peer: 'a', session: 'session1', stream: 'cam1' }
const profile = (sequence, centerOf = target.stream, camera = 'normal', sessionId = target.session) =>
  ({ sequence, sessionId, wants: { camera, centerOf } })

test('one band covers square crops with margin, rejects uncertain views', () => {
  assert.equal(middleOnly(square), true)
  assert.equal(middleOnly({ ...square, center: .52 }), true)
  assert.equal(middleOnly({ ...square, width: 440 }), true)
  for (const changes of [
    { kind: 'screen' }, { live: false }, { fit: 'contain' }, { fit: 'fill' }, { fullscreen: true },
    { moving: true }, { pending: true }, { follow: true }, { center: .53125 }, { center: .461 },
    { width: 445 }, { width: 600 }, { height: 0 }, { width: NaN }, { videoHeight: null },
    { center: Infinity }, { videoWidth: 1080, videoHeight: 1920 }, { videoWidth: 1280 }
  ]) assert.equal(middleOnly({ ...square, ...changes }), false, JSON.stringify(changes))
  assert.equal(middleOnly(), false)
  assert.equal(middleOnly(null), false)
})

test('every accepted crop remains inside the guard across source and display sizes', () => {
  let narrow = 0, wide = 0
  for (let w = 320; w <= 3840; w += 160) {
    for (let width = 92; width <= 2100; width += 41) {
      for (let position = 0; position <= 1; position += .015625) {
        const h = 9 * w / 16, height = 560
        const span = Math.min(w, width / height * h)
        const start = position * (w - span)
        const center = (start + span / 2) / w
        if (!middleOnly({ ...square, center, width, height, videoWidth: w, videoHeight: h })) {
          wide++
          continue
        }
        narrow++
        assert.ok(start >= (1 - bandWidth) / 2 * w + 2)
        assert.ok(start + span <= (1 + bandWidth) / 2 * w - 2)
      }
    }
  }
  assert.ok(narrow > 1000 && wide > 1000)
})

test('hold, refresh, immediate wide and expiry with no stale renewal', () => {
  const policy = regionPolicy()
  policy.sync(0, [target], square)
  policy.receive(1, 'a', profile(1))
  policy.receive(1 + refreshMs, 'a', profile(2))
  assert.equal(policy.active(settleMs), false)
  assert.equal(policy.active(settleMs + 1), true)
  assert.equal(policy.receive(4000, 'a', profile(3, null)), false)
  assert.equal(policy.receive(4001, 'a', profile(2)), false)
  assert.equal(policy.active(9000), false)
  policy.receive(9100, 'a', profile(4))
  assert.equal(policy.active(9100 + leaseMs - 1), true)
  assert.equal(policy.active(9100 + leaseMs), false)
  assert.equal(policy.receive(9100 + leaseMs, 'a', profile(5)), false)
  assert.equal(policy.active(9100 + leaseMs + settleMs), true)
  // If the tab wakes after a gap, renewal must settle again even if the
  // application never polled active() during the expired interval.
  assert.equal(policy.receive(31000, 'a', profile(6)), false)
  assert.throws(() => policy.active(9000))
  assert.throws(() => policy.sync(NaN, [], null))
  assert.throws(() => regionPolicy().active(-1))
})

test('session and stream identity, absence, duplicate, unsupported and malicious peers', () => {
  const policy = regionPolicy()
  policy.sync(0, [target], square)
  for (const bad of [
    {}, null, profile(-2), profile(1.2), profile(1, 'cam2'), profile(2, 'cam1', 'off'),
    profile(3, 'cam1', 'anything'), profile(4, 'cam1', 'normal', 'other')
  ]) assert.equal(policy.receive(0, 'a', bad), false)
  assert.equal(policy.receive(0, 'other', profile(5)), false)
  assert.equal(policy.active(settleMs), false)
  policy.receive(4000, 'a', profile(6))
  assert.equal(policy.active(8000), true)
  assert.equal(policy.sync(8001, [{ ...target, stream: 'cam2' }], square), false)
  assert.equal(policy.receive(8002, 'a', profile(5, 'cam2')), false)
  assert.equal(policy.active(12000), false)
  policy.receive(12000, 'a', profile(7, 'cam2'))
  assert.equal(policy.active(16000), true)
  assert.equal(policy.sync(16000, [{ ...target, session: 'new' }], square), false)
  policy.receive(16001, 'a', profile(8))
  assert.equal(policy.active(20001), false)
  policy.receive(20001, 'a', profile(1, 'cam1', 'thumbnail', 'new'))
  assert.equal(policy.active(24001), true)
  assert.equal(policy.sync(24001, [], square), false)
  for (const list of [[target,target],[{ ...target, stream: '' }],[{ ...target, session:null }]]) {
    policy.sync(25000, list, 'hidden')
    policy.receive(25000, 'a', profile(99))
    assert.equal(policy.active(25000), false)
  }
  assert.equal(policy.active(30000), false)
})

test('union includes all consumers, current local preview and rejoining legacy peer', () => {
  const b = { ...target, peer: 'b', stream: 'other' }
  const peers = [target, b]
  const policy = regionPolicy()
  policy.sync(0, peers, square)
  policy.receive(0, 'a', profile(1))
  assert.equal(policy.active(4000), false)
  policy.receive(4000, 'a', profile(2))
  policy.receive(4000, 'b', profile(1, 'other', 'pinned'))
  assert.equal(policy.active(8000), true)
  assert.equal(policy.sync(8000, peers, { ...square, pending: true }), false)
  policy.receive(8000, 'a', profile(3))
  policy.receive(8000, 'b', profile(2, 'other'))
  assert.equal(policy.sync(8000, peers, 'hidden'), false)
  assert.equal(policy.active(12000), true)
  assert.equal(policy.sync(12000, peers, null), false)
  policy.sync(12000, [target], square)
  policy.receive(12000, 'a', profile(4))
  assert.equal(policy.active(16000), true)
  assert.equal(policy.sync(16000, peers, square), false)
  policy.receive(16000, 'a', profile(5))
  policy.receive(16000, 'b', { sessionId: target.session, sequence: 3, wants: { camera: 'normal' } })
  assert.equal(policy.active(20000), false)
})

test('the full pan envelope is identical for all 181 head positions and incompatible hints fail wide', () => {
  const bounded = { ...square, follow: true, maxOffset: .09 }
  for (let i = -90; i <= 90; i++) {
    const live = { ...bounded, center: .5+i/1000, moving: true, pending: i!==0 }
    assert.equal(middleOnly(live), false)
    assert.equal(middleOnly(live,trackedBand), true)
  }
  assert.equal(middleOnly({ ...bounded,maxOffset: .09375 },trackedBand), false)
  assert.equal(middleOnly({ ...bounded,center: .61 },trackedBand), false)
  assert.equal(middleOnly({ ...bounded,width:600 },trackedBand), false)
  assert.equal(middleOnly({ ...square,width:600 },broadBand), true)
  assert.equal(middleOnly({ ...square,width:712 },broadBand), false)
  assert.equal(middleOnly({ ...bounded,width:600 },broadBand), false)
  assert.equal(middleOnly({ ...bounded,videoWidth:320,videoHeight:180 },trackedBand), false)
  assert.throws(()=>regionPolicy(1))
  for (const band of [bandWidth,trackedBand]) {
    const policy=regionPolicy(band)
    policy.sync(0,[target],square)
    const p=profile(1)
    p.wants={camera:'normal',middleOf:target.stream}
    policy.receive(0,'a',p)
    assert.equal(policy.active(4000),band===trackedBand)
    policy.receive(4001,'a',profile(2))
    assert.equal(policy.active(8001),band===bandWidth)
  }
})

test('rotate the opaque grant on a replacement which retained the stream ID', () => {
  const policy=regionPolicy()
  policy.sync(0,[target],square)
  policy.receive(0,'a',profile(1))
  assert.equal(policy.active(4000),true)
  const replacement={...target,token:'newCamera'}
  assert.equal(policy.sync(4000,[replacement],square),false)
  policy.receive(4000,'a',profile(2))
  assert.equal(policy.active(8000),false)
  policy.receive(8000,'a',profile(3,replacement.token))
  assert.equal(policy.active(12000),true)
})

test('resume full compute immediately and ease the edge without jumping', () => {
  const next = transition()
  assert.deepEqual(next(false), { skip: false, blend: 0 })
  for (let i = 1; i <= 6; i++) assert.deepEqual(next(true), { skip: i === 6, blend: i / 6 })
  assert.deepEqual(next(true), { skip: true, blend: 1 })
  assert.deepEqual(next(false), { skip: false, blend: 5/6 })
  assert.deepEqual(next(true), { skip: true, blend: 1 })
  for (let i = 5; i >= 0; i--) assert.deepEqual(next(false), { skip: false, blend: i / 6 })
  assert.deepEqual(next(), { skip: false, blend: 0 })
  for (const length of [10,12]) {
    const slow=transition(length)
    for (let i = 1; i <= length; i++) assert.deepEqual(slow(true),{skip:i===length,blend:i/length})
    for (let i = length-1; i >= 0; i--) assert.deepEqual(slow(false),{skip:false,blend:i/length})
  }
  for (const length of [0,1,1.5,Infinity,NaN,25]) assert.throws(()=>transition(length))
})


test('the playback binding sends no geometry, stops immediately on resize and expires silently', t => {
  let now=0, refresh
  const env={
    performance:{now:()=>now}, document:new EventTarget(),
    getComputedStyle:video=>video.style,
    ResizeObserver:class { observe() {} disconnect() {} },
    setInterval:fn=>{refresh=fn}, clearInterval:()=>{}, region21:undefined
  }
  for (const [name,value] of Object.entries(env)) {
    const original=Object.getOwnPropertyDescriptor(globalThis,name)
    t.after(()=>original ? Object.defineProperty(globalThis,name,original) : delete globalThis[name])
    Object.defineProperty(globalThis,name,{value,writable:true,configurable:true})
  }
  const video=()=>Object.assign(new EventTarget(),{
    readyState:4, srcObject:{id:'stream'}, videoWidth:1920,videoHeight:1080,
    style:{objectPosition:'50% 50%',visibility:'visible',objectFit:'cover'},
    width:400, height:400,
    getBoundingClientRect(){return this}
  })
  const a=new EventTarget(), b=new EventTarget(), profiles=[]
  a.readyState=b.readyState='open'
  a.send=data=>b.dispatchEvent(new MessageEvent('message',{data}))
  b.send=data=>{
    if (data.startsWith('{')) profiles.push(JSON.parse(data))
    return a.dispatchEvent(new MessageEvent('message',{data}))
  }
  const preview=video(), remote=video()
  const report=sender21(a,preview), viewer=receiver21(b,remote)
  a.dispatchEvent(new Event('open'))
  assert.ok(viewer.ready())
  b.send('start')
  viewer.change('square')
  assert.deepEqual(profiles[0].wants,{camera:'normal',screen:'normal',centerOf:'stream'})
  assert.equal(globalThis.region21().skip,false)
  now=refreshMs
  refresh()
  now=settleMs
  const step=()=>Array.from({length:6},()=>globalThis.region21()).at(-1)
  assert.equal(step().skip,true)
  assert.equal(profiles.length,2)
  preview.width=710
  preview.dispatchEvent(new Event('resize'))
  assert.equal(globalThis.region21().skip,false)
  assert.equal(profiles.length,2)
  preview.width=400
  preview.dispatchEvent(new Event('resize'))
  now+=settleMs
  assert.equal(step().skip,true)
  remote.width=710
  remote.dispatchEvent(new Event('resize'))
  assert.equal(globalThis.region21().skip,false)
  assert.deepEqual(profiles.at(-1).wants,{camera:'normal',screen:'normal'})
  refresh()
  assert.equal(profiles.length,3)
  remote.width=400
  remote.dispatchEvent(new Event('resize'))
  now+=settleMs
  assert.equal(step().skip,true)
  viewer.change('silent')
  now+=leaseMs-settleMs
  refresh()
  assert.equal(globalThis.region21().skip,false)
  assert.equal(profiles.length,4)
  viewer.change('square')
  document.pictureInPictureElement=remote
  remote.dispatchEvent(new Event('enterpictureinpicture'))
  assert.equal(profiles.at(-1).wants.centerOf,undefined)
  assert.equal(viewer.times().length,profiles.length)
  assert.ok(report().saved>=3)
  b.send('done')
  viewer.stop()
})

// The CPU test instantiates the same packed XL model as the renderer. It
// verifies resource sizes and actual dispatch counts without using a camera.
const data = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
async function graph(config, weights) {
  const files = modules(config)
  const code = files.get('longpipe-xl.js').replace('./longpipe-integer.js', data(files.get('longpipe-integer.js')))
  const { installIntegerKernels } = await import(data(code))
  const calls = []
  let allocated = 0
  const pass = {
    setPipeline() {}, setBindGroup() {}, end() {},
    dispatchWorkgroups(...size) {
      assert.ok(size.every(n => n > 0 && Number.isInteger(n)))
      calls.push(size)
    }
  }
  const device = {
    features: new Set(['shader-f16']),
    createBuffer({ size, mappedAtCreation }) {
      allocated += size
      return { size, getMappedRange: () => mappedAtCreation && new ArrayBuffer(size), unmap() {} }
    },
    createShaderModule({ code }) {
      assert.doesNotMatch(code, /NaN|undefined|Infinity/)
      return { code }
    },
    createComputePipeline: () => ({ getBindGroupLayout: () => null }),
    createBindGroup({ entries }) {
      assert.ok(entries.every(item => item.resource.buffer))
      return {}
    },
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish() {} }),
    queue: { submit() {} }
  }
  const { width: w, height: h } = config
  const canvas = { width: w, height: h, getContext: () => ({ configure() {} }) }
  const gpu = new lib.WebGPUBackend(device, canvas, 'f16')
  gpu.region21 = { buffer: {}, skip: 0 }
  gpu.shared21 = {}
  const second = Object.assign(Object.create(gpu), {
    canvas: { width:config.alternate,height:h }, ops:{...gpu.ops}, fullPitch21:w
  })
  assert.ok(installIntegerKernels(gpu, []))
  const { wrapper, base } = lib.TIER_CONFIG.xl
  const input=gpu.tensor(h,w,4)
  const model = new lib.TierModel(gpu, input, weights.base, weights.wrapper, wrapper, base)
  if (config.alternate) {
    const scratch={...gpu.shared21}
    assert.ok(installIntegerKernels(second, []))
    const central={buffer:input.buffer,w:config.alternate,h,c:4}
    const smaller=new lib.TierModel(second,central,weights.base,weights.wrapper,wrapper,base)
    assert.equal(smaller.output.buffer.size, config.alternate*h*2)
    if (config.method.startsWith('shared')) {
      assert.ok(gpu.shared21.checked > 120)
      assert.equal(gpu.shared21.checked,gpu.shared21.slots.length)
    } else {
      assert.deepEqual(gpu.shared21, scratch)
      assert.equal(Object.keys(gpu.shared21).length,4)
    }
    smaller.run()
    assert.equal(calls.length,112)
    assert.deepEqual(calls.at(-1).slice(0,2),[config.alternate/64,h/8])
    calls.length=0
  }
  assert.equal(model.output.buffer.size, w*h*2)
  model.run()
  const full = calls.splice(0)
  assert.equal(full.length, 112)
  assert.deepEqual(full.at(-1).slice(0, 2), [w/64, h/8])
  gpu.region21.skip = 1
  model.run()
  const narrow = calls.splice(0)
  gpu.region21.skip = 0
  model.run()
  assert.deepEqual(calls, full)
  if (config.method === 'tile' || config.method === 'panTile') {
    assert.deepEqual(narrow.slice(0,-4), full.slice(0,-4))
    assert.deepEqual(narrow.slice(-4).map(([x],i) => full.at(-4+i)[0]-x), config.pan ? [0,1,3,2] : [2,3,7,4])
  } else assert.deepEqual(narrow, full)
  return { width:w, height:h, allocated }
}

test('real XL weights and dispatch widths with four progressively narrower decoder stages',
  { skip: !globalThis.Float16Array }, async t => {
    for (const [name, value] of Object.entries({
      navigator: { gpu: { wgslLanguageFeatures: new Set(['packed_4x8_integer_dot_product']), getPreferredCanvasFormat: () => 'bgra8unorm' } },
      GPUBufferUsage: { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4, UNIFORM: 8 },
      GPUTextureUsage: { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4 }
    })) {
      const old = Object.getOwnPropertyDescriptor(globalThis, name)
      t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name])
      Object.defineProperty(globalThis, name, { value, configurable: true })
    }
    const bytes = await readFile(new URL('../../vendor/background-effects/longpipe/model_xl.packed.bin', import.meta.url))
    const weights = unpackWeights(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    for (const base of [1024,1280]) {
      let prior
      for (const method of ['base','tile','panTile','wide','crop','pad','focus','sharedPan','shared']) {
        const result = await graph(plan(method,base), weights)
        if (prior) {
          if (method === 'tile' || method === 'panTile') assert.equal(result.allocated, prior.allocated)
          else if (method === 'pad') assert.ok(result.allocated > prior.allocated)
          else assert.ok(result.allocated < prior.allocated)
        }
        t.diagnostic(JSON.stringify(result))
        prior = result
      }
    }
  })

test('all renderer variants match the pinned source sites', () => {
  for (const base of [1024,1280]) {
    for (const method of ['base','tile','panTile','full','overlay','wide','crop','uniform','context','warp','reduced',
      'focus','pad','pan','fullDual','cross','shared','sharedPan','sharedFull','sharedCross','sharedWide','wideTile',
      'smooth','smoothWide','balanced','sharedSimple','sharedEase','sharedPanEase','sharedGentle','sharedPanGentle']) {
      for (const options of [{trace:true},{alpha:true},{opaque:true},{}]) {
        const files = modules(plan(method,base), options)
        assert.ok(files.has('longpipe-webgpu.js'))
        assert.equal(files.has('profile18.js'), !!options.trace)
      }
    }
  }
})
