import test from 'node:test'
import assert from 'node:assert/strict'
import { atlasSize, Relief } from '../relief.js'
import { rooms } from '../architecture.js'

test('the relief atlas scales with surface quality and respects texture limits', () => {
  assert.deepEqual(atlasSize('quality',4096),[4012,2258])
  assert.deepEqual(atlasSize('balanced',4096),[3344,1882])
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
  const textures = new Set(), faces = []
  let active, pyramids = 0, grainUploads = 0
  const gl = new Proxy({
    TEXTURE0:0, TEXTURE2:2,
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
      faces.push(face)
    },
    generateMipmap() {
      if (active === 0) {
        grainUploads++
        return
      }
      assert.equal(active,2)
      pyramids++
    }
  },{get(object,name) { return object[name] ?? (() => {}) }})
  const bake = new Relief(gl,()=>({}),{})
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
  assert.deepEqual(faces,[0,1])
  draw('steel','quality')
  assert.equal(pyramids,2)
  assert.equal(bake.atlas,initial)
  draw('steel','balanced')
  assert.equal(pyramids,3)
  assert.notEqual(bake.atlas,initial)
  bake.release(gl)
  assert.equal(textures.size,1)
  assert.ok(textures.has(bake.grain))
  draw('steel','balanced')
  assert.equal(pyramids,4)
  assert.deepEqual(faces,[0,1,0,1,0,1,0,1])
})
