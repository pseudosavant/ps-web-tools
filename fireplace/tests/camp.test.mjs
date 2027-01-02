import test from 'node:test'
import assert from 'node:assert/strict'
import { campPile, campsite, material, shadowFaces, treetops } from '../campsite.js'
import { Evergreen, siderealAngle } from '../camp.js'
import { stars } from '../stars.js'
import { clearing, frame, spaceFor } from '../architecture.js'
import { bedHeight, buildGeometry, skinProfiles, Supports } from '../geometry.js'
import { rayWindow, Renderer } from '../renderer.js'
import { defaults, readSettings, sceneURL } from '../settings.js'
import { Fire } from '../simulation.js'
import { Visitor } from '../visitor.js'

const settings = {...defaults, scene: 'evergreen'}

test('Evergreen bookmarks restore the same forest and crop on phone and TV', () => {
  const a = {...settings, zoom: 136, look: 'noir', mouse: true}
  const b = readSettings(sceneURL(a,'https://example.org/fireplace/'))
  assert.deepEqual(a,b)
  assert.equal(spaceFor(b.scene),clearing)
  for (const [width,height] of [[1920,1080],[390,844]]) {
    const lens = new Float32Array(4), plate = new Float32Array(4)
    frame(lens,plate,width,height,b,b.scene)
    assert.ok(lens[2] < 0 && lens[2]+lens[0] > 0)
    assert.ok(lens[3] < clearing.ground && lens[3]+lens[1] > 1)
    frame(lens,plate,width,height,settings,b.scene)
    const visitor = new Visitor(()=>.5)
    const pose = visitor.update(5.1,true,clearing,lens)
    assert.equal(pose.y,clearing.ground)
    assert.ok(pose.z > 1.2 && pose.z < 1.95)
  }
})

test('wind-blown branches stay behind the clearing and above the culling line', () => {
  const branches = treetops()
  assert.deepEqual(branches,treetops())
  assert.ok(branches.every(Number.isFinite))
  assert.equal(branches.length%12,0)
  assert.ok(branches.length>0 && branches.length<12*6500)
  for (let i=0;i<branches.length;i+=12) {
    for (const start of [i,i+4]) {
      const z = branches[start+2]
      assert.ok(z< -4)
      const projected = .5+(branches[start+1]-.5)/(1-z/3.1)
      assert.ok(projected>.62)
    }
    assert.ok(branches[i+8]>0 && branches[i+9]>=0)
  }
})

test('Evergreen reuses only stationary materials for an unchanged view', () => {
  const camp = Object.create(Evergreen.prototype)
  let stored = 0, released = 0
  camp.allocateMaterials = () => { camp.materials = {} }
  camp.releaseMaterials = () => {
    if (camp.materials) released++
    camp.materials = null
  }
  camp.mesh = (_,bake) => {
    assert.equal(bake,true)
    stored++
  }
  const gl = {bindFramebuffer(){},clear(){},enable(){},disable(){}}
  const surface = {width:1920,height:1080}
  const renderer = {gl,surface,viewRevision:1,detail:1}
  function frame() {
    camp.beginFrame(renderer)
    camp.prepare(renderer)
  }
  frame()
  frame()
  assert.equal(stored,1)
  renderer.viewRevision++
  frame()
  assert.equal(camp.cached,false)
  renderer.viewRevision++
  frame()
  assert.equal(stored,1)
  frame()
  assert.equal(camp.cached,true)
  renderer.detail = 2
  frame()
  assert.equal(stored,3)
  // Performance keeps the cache even after switching down from Quality.
  const original = camp.materials
  renderer.detail = 0
  frame()
  frame()
  assert.equal(camp.cached,true)
  assert.equal(camp.materials,original)
  assert.equal(stored,4)
  surface.resolve = {}
  frame()
  assert.equal(released,1)
  surface.resolve = null
  renderer.recovery = 1
  frame()
  renderer.recovery = 0
  surface.width = 3840
  surface.height = 2160
  frame()
  assert.equal(stored,4)
  // A fresh start in Performance takes the same path.
  surface.width = 1920
  surface.height = 1080
  frame()
  assert.equal(camp.cached,true)
  assert.equal(stored,5)
})

test('MSAA reuses the sample mask while relighting the surface every frame', () => {
  const camp = Object.create(Evergreen.prototype)
  let masks = 0, lights = 0
  camp.allocateMaterials = () => { camp.materials = {} }
  camp.coverage = () => { masks++ }
  camp.mesh = () => {}
  camp.relight = {}
  const gl = {bindFramebuffer(){},clear(){},enable(){},disable(){},drawArrays(){},
    activeTexture(){},bindTexture(){}}
  const surface = {width:1920,height:1080,resolve:{},stencil:true}
  const renderer = {gl,surface,viewRevision:1,detail:0,use(pass) {
    assert.equal(pass,camp.relight)
    lights++
  }}
  for (const view of [1,1,1,2,3,3,3]) {
    renderer.viewRevision = view
    camp.beginFrame(renderer)
    camp.prepare(renderer)
  }
  assert.equal(masks,2)
  assert.equal(lights,5)
})

test('only the MSAA bake draws fixed terrain again for edge addresses', () => {
  const camp = Object.assign(Object.create(Evergreen.prototype), {
    foreground:30,fixed:120,count:135,materials:{edge:{},grid:{width:240,height:135,fb:{}}},tiles:{},flies:{},close:{},land:{},
    classify:{},neighbors:{},edge:{},copy:{},relight:{},sky:{}
  })
  const draws = []
  let pass, target, mask, resolves = 0
  const surface = {width:1920,height:1080,resolve:{},stencil:true,fb:{}}
  const gl = {
    STENCIL_TEST:1, DRAW_FRAMEBUFFER:2, EQUAL:3, LESS:4,
    enable(){}, clear(){}, bindVertexArray(){}, colorMask(){}, stencilOp(){},
    uniform1i(){}, uniform1f(){}, blendFunc(){}, depthMask(){}, activeTexture(){}, bindTexture(){},
    disable(mode) { if (mode===this.STENCIL_TEST) mask = 0 },
    bindFramebuffer(_,fb) { target = fb },
    stencilFunc(_,ref) { mask = ref },
    depthFunc(mode) { this.depth = mode },
    drawElements(_,count) { draws.push([pass,count,mask]) },
    viewport(x,y,w,h) { this.size = [w,h] },
    drawArrays(_,start,count) {
      if (pass===camp.tiles) {
        assert.equal(target,camp.materials.grid.fb)
        assert.deepEqual(this.size,[240,135])
      }
      draws.push([pass,count,mask])
    },
    drawArraysInstanced(_,start,count,instances) {
      assert.equal(pass,camp.edge)
      assert.equal(instances,240*135)
      assert.deepEqual(this.size,[1920,1080])
      draws.push([pass,count,mask])
    },
    blitFramebuffer(...args) {
      assert.equal(target,camp.materials.edge)
      assert.deepEqual(args.slice(0,8),[0,0,1920,1080,0,0,1920,1080])
      resolves++
    }
  }
  const renderer = {gl,surface,detail:2,viewRevision:1,settings:{},lens:[1,.5,0,0],
    use(program) { pass = program }}
  for (let i=0;i<3;i++) {
    camp.beginFrame(renderer)
    camp.prepare(renderer)
    assert.equal(gl.depth,gl.LESS)
    camp.draw(renderer)
    assert.equal(mask,0)
  }
  assert.equal(resolves,1)
  assert.equal(draws.filter(([p])=>p===camp.tiles).length,1)
  assert.deepEqual(draws.filter(([p])=>p===camp.neighbors),[[camp.neighbors,90,1]])
  assert.deepEqual(draws.filter(([p])=>p===camp.land).map(d=>d[1]),[90,15,15,15])
  for (const [program,count,ref] of [[camp.close,30,3],[camp.edge,4,1],[camp.copy,3,2]]) {
    assert.equal(draws.filter(([p,n,m])=>p===program && n===count && m===ref).length,3)
  }
})

test('the indexed camp mesh fits in 16 bits and excludes the ground from the shadow casters', () => {
  const {vertices,indices,casts,foreground,fixed} = campsite()
  const count = vertices.length/12
  assert.ok(Number.isInteger(count) && count < 65536)
  assert.ok(vertices.every(Number.isFinite))
  assert.equal(casts % 3,0)
  assert.equal(indices.length % 3,0)
  assert.ok(indices.every(index => index < count))
  const kinds = new Set()
  const close = new Set([material.granite,material.firewood,material.cut])
  assert.ok(fixed>casts && fixed<indices.length && fixed%3===0)
  assert.ok(foreground>0 && foreground<casts && foreground%3===0)
  for (let i = 0; i < indices.length; i++) {
    const kind = vertices[indices[i]*12 + 11]
    assert.equal(close.has(kind),i<foreground)
    assert.equal(kind===material.foliage || kind===material.grass,i>=fixed)
    if (i < casts) assert.notEqual(kind,material.ground)
    kinds.add(kind)
  }
  assert.deepEqual(kinds,new Set(Object.values(material)))
  // Contact darkening stays in the terrain mesh and leaves the central
  // part of the path unobstructed for the visitor.
  let shaded = 0, clear = 0
  for (let i=0;i<vertices.length;i+=12) {
    if (vertices[i+11]!==material.ground || vertices[i+2]<.9) continue
    if (vertices[i+6]<.6) shaded++
    if (vertices[i+6]===1) clear++
  }
  assert.ok(shaded>0 && clear>shaded)
  const faces = shadowFaces({vertices,indices,casts})
  assert.ok(faces.reduce((n,f)=>n+f.length,0)<casts*3)
  const corners = faces.map(f=>new Set(f))
  for (const i of new Set(indices.subarray(0,casts))) {
    for (const [x,y,z] of [[0,.55,0],[-.4,.26,.2],[.4,.82,-.2]]) {
      const a = vertices[12*i]-x, b = vertices[12*i+1]-y, c = vertices[12*i+2]-z
      const reach = [a,-a,b,-b,c,-c]
      const face = reach.indexOf(Math.max(...reach))
      if (reach[face]>.2) assert.ok(corners[face].has(i))
    }
  }
})

function checkLandings(scene) {
  const settings = {...defaults,scene}
  const {vertices,parts} = buildGeometry()
  const profiles = skinProfiles(vertices,parts,48,112)
  for (let sample=1;sample<=24;sample++) {
    let seed = 837*sample
    const f = new Fire(undefined,()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
    const r = new Renderer(null,settings)
    r.scene = scene
    r.camp = {pile:campPile}
    r.profiles = profiles
    assert.ok(f.addLog() && f.addLog())
    const firstLength = []
    for (let j=0;j<150;j++) {
      f.update(1/60,settings)
      r.position(f)
      for (const i of [5,6]) {
        if (f.logs[i].drop) continue
        const a = r.endpoints[i]
        const length = Math.hypot(a[4]-a[0],a[5]-a[1],a[6]-a[2])
        firstLength[i] ??= length
        assert.ok(Math.abs(length-firstLength[i])<.007)
      }
    }
    const {supports,axes,beneath} = r.sections
    for (const i of [5,6]) {
      const a = r.endpoints[i]
      for (const k of [0,4]) {
        if (scene === 'evergreen') assert.ok((a[k]/.59)**2+(a[k+2]/.45)**2<1)
        else assert.ok(Math.abs(a[k])<.541 && Math.abs(a[k+2])<.304 && a[k+1]+a[3]<.8)
      }
      supports.setWood(profiles,axes,i,f.logs[i].char)
      supports.profile(a,beneath,beneath.indexOf(axes[i]))
      const touched = []
      const steps = supports.heights.length-1
      for (let j=0;j<=steps;j++) {
        const gap = a[1]+(a[5]-a[1])*j/steps-supports.heights[j]
        assert.ok(gap>-.00001)
        if (gap<.011) touched.push(j)
      }
      assert.ok(touched[0]<steps*.45 && touched.at(-1)>steps*.55)
      const left = supports.contacts[touched[0]]
      assert.ok(left<0 || touched.some(j=>supports.contacts[j]!==left))
    }
  }
}

test('two successive throws straddle their supports inside the stone ring', () => checkLandings('evergreen'))
test('two successive throws straddle their supports on the iron grate', () => checkLandings('brick'))

test('a zoomed view above the old ceiling still shades the outdoor flame tips', () => {
  const box = new Int32Array(4)
  for (const row of [.25,.6,.74,.87,.96,.99]) {
    const height = row+4*Math.max(0,row-.6)**2
    rayWindow(box,[.5,.05,-.25,height],864,540,null,true)
    assert.ok(box[1]<=row*540 && box[1]+box[3]>=row*540)
  }
})

test('Polaris is in the northern catalogue and the sky turns once per sidereal day', () => {
  const now = Date.UTC(2027,0,1)
  const turn = ms => (siderealAngle(now+ms)-siderealAngle(now)+2*Math.PI)%(2*Math.PI)
  assert.ok(Math.abs(turn(3600000)*180/Math.PI-15.04107)<.00001)
  assert.ok(Math.cos(turn(86164091))>.9999999999)
  assert.equal(stars.length%3,0)
  let pole = 0
  for (let i=0;i<stars.length;i+=3) if (stars[i+1]>stars[pole+1]) pole=i
  assert.ok(Math.abs(stars[pole]*24/65535-2.5302)<.001)
  assert.ok(Math.abs(stars[pole+1]*90/65535-89.2642)<.001)
  assert.equal(Math.floor(stars[pole+2]/8),402)
})

test('leaving Evergreen releases the bark texture exactly once', () => {
  const camp = Object.create(Evergreen.prototype)
  const uploads = [], freed = []
  let bound
  const gl = {
    TEXTURE14:14, activeTexture(unit) { assert.equal(unit,14) },
    createTexture:()=>({}), bindTexture(_,tex) { bound=tex },
    texImage2D(...args) { uploads.push(args.at(-1)) },
    texParameteri() {}, generateMipmap() {},
    deleteTexture(tex) { freed.push(tex) }
  }
  const image = {}
  camp.bindBark(gl,image)
  const fir = bound
  assert.deepEqual(uploads,[image])
  assert.deepEqual(freed,[])
  camp.release(gl)
  camp.release(gl)
  assert.deepEqual(freed,[fir])
  assert.equal(camp.bark,null)
})

test('outdoor wood rests on the coal bed and indoor wood regains the grate', () => {
  const supports = new Supports()
  const axis = [-.3,0,.1,.07,.3,0,.1,0]
  supports.onCoals = true
  supports.profile(axis,[],0)
  for (let i=0; i<supports.floor.length; i++) {
    const expected = bedHeight(-.3+.6*i/(supports.floor.length-1),.1)+.012+.07*.87*.966
    assert.ok(Math.abs(supports.floor[i]-expected)<1e-6)
  }
  const r = new Renderer(null,settings)
  const f = new Fire(undefined,()=>.5)
  r.camp = {pile:campPile}
  r.scene = settings.scene
  r.position(f)
  assert.equal(r.sections.supports.onCoals,true)
  const outside = r.endpoints[0][1]
  const fuel = f.logs.map(log=>log.fuel)
  r.scene = 'brick'
  r.position(f)
  assert.equal(r.sections.supports.onCoals,false)
  assert.ok(r.endpoints[0][1]>outside)
  assert.deepEqual(f.logs.map(log=>log.fuel),fuel)
  r.scene = settings.scene
  f.addLog()
  for (let i=0;i<310;i++) {
    f.update(.1,{...settings,mode:'wind',duration:5,speed:'10'})
    r.position(f)
    assert.ok(r.sections.data.every(Number.isFinite))
  }
  assert.equal(f.remaining,0)
})
