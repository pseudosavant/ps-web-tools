import test from 'node:test'
import assert from 'node:assert/strict'
import { campPile, campsite, material, shadowFaces } from '../campsite.js'
import { Evergreen } from '../camp.js'
import { clearing, frame, spaceFor } from '../architecture.js'
import { bedHeight, Supports } from '../geometry.js'
import { Renderer } from '../renderer.js'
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

test('the indexed camp mesh fits in 16 bits and excludes the ground from the shadow casters', () => {
  const {vertices,indices,casts} = campsite()
  const count = vertices.length/12
  assert.ok(Number.isInteger(count) && count < 65536)
  assert.ok(vertices.every(Number.isFinite))
  assert.equal(casts % 3,0)
  assert.equal(indices.length % 3,0)
  assert.ok(indices.every(index => index < count))
  const kinds = new Set()
  for (let i = 0; i < indices.length; i++) {
    const kind = vertices[indices[i]*12 + 11]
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

test('Blocks can borrow the bark unit without forcing a second decode or losing the next indoor map', () => {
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
  camp.release(gl,true)
  bound = null
  camp.bindBark(gl)
  assert.equal(bound,fir)
  assert.deepEqual(uploads,[image])
  assert.deepEqual(freed,[])
  camp.release(gl,false)
  camp.release(gl,false)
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
