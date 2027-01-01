import test from 'node:test'
import assert from 'node:assert/strict'
import { atlasSize, Relief } from '../relief.js'
import { rooms } from '../architecture.js'

test('the relief atlas scales with surface quality and respects texture limits', () => {
  assert.deepEqual(atlasSize('quality',4096),[2758,1552])
  assert.deepEqual(atlasSize('balanced',4096),atlasSize('quality',4096))
  assert.deepEqual(atlasSize('performance',4096),[1254,705])
  for (const limit of [2048,4096,8192]) {
    for (const quality of ['performance','balanced','quality']) {
      const [w,h] = atlasSize(quality,limit)
      assert.ok(w <= limit && h <= limit)
      assert.ok(Math.abs(h-w*941/1672) < 1)
    }
  }
})

test('relief reuses the two faces across frames, resizing and room changes', () => {
  const textures = new Set(), faces = [], visits = [0,0]
  let active, pyramids = 0, grainUploads = 0, offset, rows, height, failOnce = false
  const gl = new Proxy({
    TEXTURE0:0, TEXTURE2:2, FRAMEBUFFER_COMPLETE:1,
    isContextLost() { return false },
    checkFramebufferStatus() {
      if (failOnce) {
        failOnce = false
        return 0
      }
      return 1
    },
    texStorage3D(_,levels,format,w,h) { height = h },
    texStorage2D(_,levels,format,w,h) {
      rows = h
      assert.ok(w*h*4 < 3*1024*1024)
    },
    viewport(x,y) { if (y <= 0 && active === 0) offset = -y },
    scissor(x,y,w,h) {
      const face = faces.at(-1)
      assert.equal(visits[face],y)
      visits[face] += h
    },
    getParameter() { return 4096 },
    activeTexture(n) { active = n },
    createTexture() {
      const tex = {}
      textures.add(tex)
      return tex
    },
    deleteTexture(tex) { assert.ok(textures.delete(tex)) },
    framebufferTextureLayer(fb,slot,tex,level,face) {
      assert.ok(textures.has(tex))
      // Even the three-pitch normal taps must land inside the strip.
      const row = visits[face]
      const border = Math.ceil(2.13*height/941)
      assert.ok(offset <= Math.max(0,row-border))
      assert.ok(offset+rows >= Math.min(height,row+256+border))
      faces.push(face)
    },
    generateMipmap() {
      if (active === 0) {
        grainUploads++
        return
      }
      assert.equal(active,2)
      assert.deepEqual(visits,[height,height])
      visits.fill(0)
      pyramids++
    }
  },{get(object,name) { return object[name] ?? (() => {}) }})
  const bake = new Relief(gl,{shape:{},normals:{}},{})
  function draw(scene,quality) {
    bake.update(gl,scene,rooms[scene],quality)
    assert.equal(active,0)
    assert.equal(textures.size,2)
    assert.equal(grainUploads,1)
  }
  draw('brick','quality')
  const initial = bake.atlas
  for (let i=0;i<30;i++) draw('brick','quality')
  assert.equal(pyramids,1)
  assert.deepEqual([...new Set(faces)],[0,1])
  draw('steel','quality')
  assert.equal(pyramids,2)
  assert.equal(bake.atlas,initial)
  draw('steel','balanced')
  assert.equal(pyramids,2)
  assert.equal(bake.atlas,initial)
  draw('steel','performance')
  assert.equal(pyramids,3)
  assert.notEqual(bake.atlas,initial)
  bake.release(gl)
  assert.equal(textures.size,1)
  assert.ok(textures.has(bake.grain))
  failOnce = true
  draw('steel','balanced')
  assert.equal(height,705)
  draw('steel','quality')
  assert.equal(pyramids,4)
  const small = bake.atlas
  draw('stone','quality')
  assert.equal(pyramids,5)
  assert.equal(bake.atlas,small)
  assert.equal(height,705)
})
