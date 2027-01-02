import test from 'node:test'
import assert from 'node:assert/strict'
import { blockPile, BlockSupports, blockCuts, model, shape, ToyHearth } from '../toy.js'
import { Renderer } from '../renderer.js'
import { Fire } from '../simulation.js'
import { defaults, readSettings, sceneURL } from '../settings.js'

test('the block scene has its own bookmark and preserves independent fire controls', () => {
  const settings = {...defaults, scene:'toy', airflow:81, zoom:186, look:'vivid', intensity:79}
  const url = sceneURL(settings,'https://example.org/fireplace/')
  assert.match(url,/scene=toy/)
  assert.deepEqual(readSettings(url), settings)
})

test('brick and stud instances refer to the room and all seven logs', () => {
  const mounts = new Set()
  for (const [kind,parts] of model().entries()) {
    assert.equal(parts.length%16,0)
    assert.ok(parts.every(Number.isFinite))
    assert.ok(parts.length > 0)
    for (let i=0;i<parts.length;i+=16) {
      const radius = parts[i+7]
      assert.equal(parts[i+15],kind)
      assert.ok((kind === 3 ? radius === 0 : radius > 0) && radius < Math.min(...parts.slice(i+4,i+7)))
      mounts.add(parts[i+3])
    }
  }
  assert.deepEqual(mounts,new Set([0,1,2,3,4,5,6,7]))
})

test('the three surrounds keep the same coals, logs and spares', () => {
  const room = model('lodge')
  const logs = cylinders => {
    const cuts = []
    for (let i=0; i<cylinders.length; i+=16) {
      if (cylinders[i+3] || cylinders[i+12] === 7) cuts.push(...cylinders.slice(i,i+16))
    }
    return cuts
  }
  for (const design of ['deco','chateau']) {
    const pieces = model(design)
    assert.deepEqual(pieces[4],room[4])
    assert.deepEqual(logs(pieces[1]),logs(room[1]))
    assert.notDeepEqual(pieces[0],room[0])
    assert.ok(pieces[0].some((v,i)=>i%16 === 12 && v === 9 && pieces[0][i+2] !== 0))
    assert.equal(pieces[2].length === 0,design === 'deco')
    for (const list of pieces) {
      assert.ok(list.every(Number.isFinite))
      for (let i=0;i<list.length;i+=16) {
        assert.ok(list[i+7] < Math.min(...list.slice(i+4,i+7)))
      }
    }
    const saved = {...defaults,scene:'toy',design}
    assert.deepEqual(readSettings(sceneURL(saved,'https://example.org/')),saved)
  }
  assert.equal(readSettings('https://example.org/?design=unknown').design,'lodge')
})

test('the renderer draws the six bows and both halves of each triangular tile pair', () => {
  for (const [name, pairs] of [['lodge',0],['deco',16],['chateau',8]]) {
    const [tiles,,arches] = model(name)
    assert.equal(arches.length/16,name === 'deco' ? 0 : 6)
    for (let i=0; i<arches.length; i+=16) {
      assert.equal(Math.abs(arches[i]),7.5)
      assert.deepEqual(arches.slice(i+4,i+7).map(n=>Math.round((n+.006)*20)),[50,48,10])
    }
    const halves = tiles.filter((v,i)=>i%16 === 12 && v === 10)
    assert.equal(halves.length,pairs*2)
  }
})

test('all piece indices stay within their vertex buffers', () => {
  const stride = 6
  for (let kind=0;kind<model().length;kind++) {
    const mesh = shape(kind)
    assert.equal(mesh.indices.length%3,0)
    assert.equal(mesh.vertices.length%stride,0)
    assert.ok(mesh.vertices.every(Number.isFinite))
    assert.ok(mesh.indices.every(i=>i>=0 && i<mesh.vertices.length/stride && i<65536))
  }
})

test('the blurred floor uses fewer triangles while keeping both caps closed', () => {
  for (const kind of [1,4]) {
    const {vertices,indices,mirror} = shape(kind)
    assert.ok(mirror.length > 0 && mirror.length <= indices.length/2)
    const edges = new Map()
    for (let i=0; i<mirror.length; i++) {
      const a = mirror[i], b = mirror[i%3 === 2 ? i-2 : i+1]
      assert.ok(a>=0 && a<vertices.length/6 && a!==b)
      const key = Math.min(a,b)*65536+Math.max(a,b)
      edges.set(key,(edges.get(key) || 0)+1)
    }
    for (const count of edges.values()) assert.equal(count,2)
  }
})

test('a single closed mesh forms the clear plate and its protruding stud', () => {
  const {vertices,indices} = shape(4)
  const edges = new Set()
  const add = (a,b) => {
    if (!edges.delete(b+','+a)) edges.add(a+','+b)
  }
  for (let i=0; i<indices.length; i+=3) {
    const [a,b,c] = indices.slice(i,i+3)
    add(a,b)
    add(b,c)
    add(c,a)
  }
  assert.equal(edges.size,0)
  let rim = 0, cap = 0
  for (let i=0; i<vertices.length; i+=6) {
    const [x,y,z,,ny] = vertices.slice(i,i+5)
    const r = Math.hypot(x,z)
    assert.ok(y>=-.195 && y<=.38 && r<.486)
    if (y === .195 && r>.4 && ny === 1) rim++
    if (y === .38 && r>.25 && r<.30 && ny === 1) cap++
  }
  assert.ok(rim>=16 && rim===cap)
})

test('the floor mirror draws only the visible prefix of each instance buffer', () => {
  const uploaded = [], draws = []
  let vao
  const gl = new Proxy({
    ARRAY_BUFFER:1,
    createVertexArray() { return uploaded.length },
    bindVertexArray(next) { vao = next },
    bufferData(type,data) { if (type === 1) uploaded[vao] = data },
    drawElementsInstanced(mode,count,type,offset,n) { draws.push([vao,n]) }
  },{get(object,name) { return object[name] ?? (()=>{}) }})
  const toy = new ToyHearth(gl,()=>({}),()=>({release(){}}))
  const renderer = {use(){},sections:{},lens:[20,20,-10,-10],surface:{}}
  toy.draw(renderer)
  // Each of the two lights sees the four stationary opaque batches.
  const light = draws.splice(0,8)
  assert.deepEqual(light.slice(0,4),light.slice(4))
  const direct = draws.splice(-6)
  assert.equal(direct.length,6)
  assert.ok(draws.length>0 && draws.length<direct.length)
  const reflected = new Map(draws)
  for (const [index,count] of direct) {
    const data = uploaded[index], prefix = reflected.get(index) ?? 0
    assert.equal(count,data.length/16)
    for (let i=0; i<count; i++) assert.equal(data[16*i+13],Number(i<prefix))
  }
  draws.length = 0
  renderer.lens = [1,.65,-.5,.16]
  toy.draw(renderer)
  assert.ok(draws.length > 0 && draws.length <= direct.length)
  for (const [index,count] of draws) assert.ok(count <= uploaded[index].length/16)
  const total = items => items.reduce((n,[,count]) => n+count,0)
  assert.ok(total(draws) < .7*total(direct))
  assert.ok(draws.find(([i])=>i === 0)[1] === 40)
  draws.length = 0
  renderer.lens = [20,20,-10,-10]
  toy.draw(renderer)
  assert.deepEqual(draws.slice(-6),direct)
  toy.release()
})

test('stationary Blocks reuse geometry and keep lighting and logs live in both views', () => {
  let meshes = 0, lights = 0, copies = 0, live = 0, fail = false
  const gl = new Proxy({
    drawElementsInstanced() { meshes++ },
    drawArrays() { lights++ },
    blitFramebuffer() { copies++ }
  },{get(object,name) { return object[name] ?? (()=>{}) }})
  const toy = new ToyHearth(gl,()=>({}),(gl,width,height)=>{
    if (fail) throw Error('No more render targets')
    live++
    return {width,height,release(){live--}}
  })
  const r = {use(){},sections:{},lens:new Float32Array([3,1.75,-1.5,-.25]),surface:{width:1920,height:1080}}
  const draw = n => {
    meshes = lights = copies = 0
    for (let i=0; i<n; i++) toy.draw(r)
    return [meshes,lights,copies]
  }
  draw(2)
  assert.equal(live,1)
  draw(3)
  assert.equal(copies,6)
  assert.equal(live,7)
  assert.deepEqual(draw(4),[8,8,0])
  r.lens[2] += .01
  assert.ok(draw(1)[0] > 2)
  // A pan changes the directly visible surfaces. The reflection is
  // independent of that crop and needs only its normal lighting pass.
  assert.equal(lights,1)
  draw(4)
  assert.equal(copies,3)
  assert.equal(live,7)
  assert.deepEqual(draw(1),[2,2,0])
  // A new MSAA target at the same size needs no new cache allocations.
  fail = true
  r.surface = {width:1920,height:1080}
  draw(5)
  assert.equal(copies,3)
  assert.equal(live,7)
  assert.deepEqual(draw(1),[2,2,0])
  fail = false
  r.surface = {width:960,height:540}
  draw(1)
  assert.equal(live,1)
  draw(2)
  assert.equal(live,3)
  fail = true
  assert.ok(draw(8)[0] > 16)
  assert.equal(copies,0)
  assert.equal(live,1)
  toy.release()
  assert.equal(live,0)
})

test('panning and tight crops reuse the whole floor mirror when it returns', () => {
  let copies = 0, lights = 0
  const gl = new Proxy({
    drawArrays() { lights++ },
    blitFramebuffer() { copies++ }
  },{get(object,name) { return object[name] ?? (()=>{}) }})
  const toy = new ToyHearth(gl,()=>({}),()=>({release(){}}))
  const r = {use(){},sections:{},lens:new Float32Array([.8,.65,-1.5,-.25]),surface:{width:1920,height:1080}}
  const reflected = toy.parts.map(part=>part.mirror)
  for (let j=0;j<8;j++) {
    r.lens[2] += .01
    toy.draw(r)
    if (j<5) assert.deepEqual(toy.parts.map(part=>part.mirror),reflected)
  }
  assert.equal(copies,3)
  assert.equal(lights,4)
  r.lens[3] = .12
  toy.draw(r)
  assert.equal(lights,4)
  r.lens[2] = .7
  r.lens[3] = -.25
  toy.draw(r)
  assert.equal(copies,3)
  assert.equal(lights,5)
  toy.release()
})

test('changing surrounds replaces the mesh and bakes shadows once without recompiling', () => {
  let meshes = 0, programs = 0, shadows = 0
  const gl = new Proxy({
    createVertexArray() { return ++meshes },
    deleteVertexArray() { meshes-- },
    framebufferTextureLayer() { shadows++ }
  },{get(object,name) { return object[name] ?? (()=>{}) }})
  const toy = new ToyHearth(gl,()=>({handle:++programs}),()=>({release(){}}))
  const r = {use(){},sections:{},settings:{},lens:[3,1.75,-1.5,-.25],surface:{width:1920,height:1080}}
  const count = programs
  for (const [i,design] of ['lodge','chateau','deco','lodge'].entries()) {
    r.settings.design = design
    toy.draw(r)
    assert.equal(toy.still,1)
    for (let j=0;j<6;j++) toy.draw(r)
    r.lens[3] += .003
    toy.draw(r)
    assert.equal(shadows,2*(i+1))
    assert.equal(meshes,6)
    assert.equal(programs,count)
  }
  toy.release()
  assert.equal(meshes,0)
})

test('every round log has a joint where its two sections separate', () => {
  const cylinders = model()[1]
  assert.equal(blockPile.length,blockCuts.length)
  for (const [log,cut] of blockCuts.entries()) {
    const pieces = []
    for (let i=0;i<cylinders.length;i+=16) {
      if (cylinders[i+3] !== log+1) continue
      const center = cylinders[i]/8, half = cylinders[i+5]/8
      pieces.push([center-half,center+half])
      assert.ok(center-half > cut || center+half < cut)
    }
    assert.equal(pieces.length,log<2 ? 5 : 6)
    assert.ok(pieces.some(([,end])=>Math.abs(end-cut)<.001))
    assert.ok(pieces.some(([start])=>Math.abs(start-cut)<.001))
  }
})

test('only the two opposed faces at each joint release heat as they separate', () => {
  const cylinders = model()[1]
  const faces = Array.from(blockCuts,()=>[])
  for (let j=0;j<cylinders.length;j+=16) {
    const sign = cylinders[j+11]
    if (!sign) continue
    const i = cylinders[j+3]-1
    assert.ok(i>=0)
    const edge = (cylinders[j]+sign*cylinders[j+5])/8
    assert.ok(Math.abs(edge-blockCuts[i])<.001)
    faces[i].push(sign)
  }
  for (const pair of faces) assert.deepEqual(pair,[1,-1])
})

test('the initial Blocks fire has three distinct early breaks, with one sound each', () => {
  const settings = {...defaults,scene:'toy',speed:'10',mode:'realistic',intensity:100}
  for (const seed of [.01,.5,.99]) {
    const heard = []
    const f = new Fire((type,amount,pan,i)=>{if (type==='collapse') heard.push(i)},()=>seed)
    const r = new Renderer(null,settings)
    r.scene = 'toy'
    r.toy = {pile:blockPile,supports:new BlockSupports(),sources:Array(7).fill(1),jointHeat:new Float32Array(7)}
    r.position(f)
    for (const i of [0,3,4]) assert.equal(r.sections.cuts[i],1)
    for (let j=0;j<150;j++) f.update(.5,settings)
    assert.deepEqual(heard,[3,0,4])
    r.position(f)
    for (const i of [3,0,4]) {
      const left = r.sections.axes[i], right = r.sections.axes[i+7]
      assert.ok(Math.abs(r.sections.cuts[i]-blockCuts[i])<1e-6)
      const span = a=>Math.hypot(a[4]-a[0],a[6]-a[2])
      assert.ok(Math.abs(span(left)+span(right)-span(r.endpoints[i]))<1e-6)
      assert.ok(Math.hypot(left[4]-right[0],left[6]-right[2]) > .02)
    }
    assert.ok(r.toy.jointHeat[3]<.03)
    const remaining = f.remaining
    r.scene = 'brick'
    f.update(0,{...settings,scene:'brick'})
    r.position(f)
    assert.equal(r.sections.cuts[4],1)
    assert.equal(f.remaining,remaining)
    assert.deepEqual(heard,[3,0,4])
  }
})

test('the spare stack and every log on the grate use matching round bricks', () => {
  const cylinders = model()[1]
  const spare = []
  for (let i=0;i<cylinders.length;i+=16) {
    if (!cylinders[i+3] && cylinders[i+12] === 7) spare.push(cylinders[i+4])
  }
  assert.equal(spare.length,12)
  for (const [x,y,z,u,v,w,r] of blockPile) {
    assert.ok(spare.every(radius => Math.abs(.074*radius-r)<.00001))
    const length = Math.hypot(x-u,y-v,z-w)/.074
    assert.ok(Math.abs(length/1.2-Math.round(length/1.2)) < .12)
  }
})

test('the crosspiece rests at an angle and separates when the supports burn down', () => {
  for (const seed of [.03,.52,.87]) {
    const settings = {...defaults,scene:'toy',mode:'realistic',speed:'10'}
    const r = new Renderer(null,settings)
    r.scene = settings.scene
    r.toy = {pile:blockPile,supports:new BlockSupports(),sources:Array(7).fill(1)}
    const f = new Fire(undefined,()=>seed)
    r.position(f)
    const axis = r.sections.axes[4]
    assert.ok(axis[5] > axis[1])
    const original = axis[5]
    f.update(160,settings)
    r.position(f)
    assert.ok(axis[5] < original)
    assert.ok(r.sections.cuts[4] < 1)
    assert.ok(r.sections.axes[11][3] > 0)
  }
})

test('the free end of a broken log lands on the grate during a fast burn', () => {
  const settings = {...defaults,scene:'toy',mode:'wind',duration:5,speed:'10'}
  const r = new Renderer(null,settings)
  r.scene = settings.scene
  r.toy = {pile:blockPile,supports:new BlockSupports(),sources:Array(7).fill(1)}
  for (const seed of [.03,.52,.87]) {
    const f = new Fire(undefined,()=>seed)
    f.update(20,settings)
    r.position(f)
    const end = r.sections.axes[11]
    assert.ok(end[3] > .06)
    for (const y of [end[1],end[5]]) assert.ok(Math.abs(y-end[3]-r.toy.supports.base)<.002)
  }
})

test('clear plates and their studs fit between or below the grate rails', () => {
  const [boxes,,,,coals] = model()
  let rails = 0, above = 0
  const base = new BlockSupports().base/.074
  for (let k=0;k<boxes.length;k+=16) {
    const [x,y,z,,w,h,d] = boxes.slice(k,k+7)
    if (Math.abs(x)>8 || Math.abs(y+h-base)>.02) continue
    rails++
    for (let i=0;i<coals.length;i+=16) {
      const [u,v,t] = coals.slice(i,i+3)
      const tilt = Math.hypot(coals[i+12],coals[i+14])
      const up = Math.sqrt(1-tilt*tilt)
      const below = .195*up+.485*tilt
      const above = Math.max(below,.38*up+.295*tilt)
      assert.ok(v>=below-.00001)
      if (v+above < y-h || v-below > y+h) continue
      const dx = Math.max(0,Math.abs(x-u)-w)
      const dz = Math.max(0,Math.abs(z-t)-d)
      assert.ok(dx*dx+dz*dz >= .53**2,`coal at ${u},${t} intersects iron at ${x},${z}`)
    }
  }
  for (let i=0;i<coals.length;i+=16) if (coals[i+1]>base) above++
  assert.ok(above > 0)
  assert.ok(rails > 5)
})

test('the outer ends of the lower round bricks have iron supports', () => {
  const [boxes] = model()
  const base = new BlockSupports().base/.074
  for (const [x,z] of [[-6.88,-4.27],[6.58,-2.78],[-6.36,3.54],[6.42,3.48]]) {
    let supported = false
    for (let i=0;i<boxes.length;i+=16) {
      const [u,v,t,,w,h,d] = boxes.slice(i,i+7)
      if (Math.abs(v+h-base)<.02 && Math.abs(u-x)<w && Math.abs(t-z)<d) supported = true
    }
    assert.ok(supported,`missing support at ${x},${z}`)
  }
})

test('loose studs tumble into a repeatable heap and draw from back to front', () => {
  const coals = model()[4]
  assert.deepEqual(model()[4],coals)
  let z = -Infinity, tipped = 0, escaped = 0
  const positions = new Set()
  for (let i=0;i<coals.length;i+=16) {
    assert.ok(coals[i+2] > z)
    z = coals[i+2]
    positions.add(coals[i]+','+z)
    const tilt = Math.hypot(coals[i+12],coals[i+14])
    assert.ok(tilt<1)
    if (tilt>.25) tipped++
    if (z>8.5) escaped++
    assert.ok(coals[i+11] > 0)
  }
  assert.equal(positions.size,coals.length/16)
  assert.ok(tipped>positions.size*.35)
  assert.ok(escaped>3)
})

test('switching rooms preserves fuel and never resizes round bricks to a real wood variant', () => {
  for (const seed of [.01,.99]) {
    const f = new Fire(undefined, () => seed)
    const r = new Renderer(null,defaults)
    r.scene = 'brick'
    f.addLog()
    f.addLog()
    // Let both queued tosses land and settle before measuring their axes.
    f.update(2,{mode:'realistic'})
    r.position(f)
    const before = r.beams.slice()
    const remaining = f.remaining
    r.scene = 'toy'
    r.toy = {pile:blockPile,supports:new BlockSupports(),sources:Array(7).fill(1)}
    r.position(f)
    for (const i of [5,6]) {
      const a = r.endpoints[i], b = blockPile[i]
      assert.ok(Math.abs(a[3]-b[6]) < 1e-6)
      const ax = a[4]-a[0], az = a[6]-a[2]
      const bx = b[3]-b[0], bz = b[5]-b[2]
      assert.ok(Math.abs(Math.hypot(ax,az)-Math.hypot(bx,bz)) < 1e-6)
      assert.ok(Math.abs(Math.atan2(az,ax)-Math.atan2(bz,bx)) < .075)
    }
    r.scene = 'brick'
    r.position(f)
    assert.deepEqual(r.beams,before)
    assert.equal(f.remaining,remaining)
  }
})
