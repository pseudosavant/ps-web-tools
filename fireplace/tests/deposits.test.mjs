import test from 'node:test'
import assert from 'node:assert/strict'
import { Deposits } from '../deposits.js'

function setup() {
  const draws = [], clears = []
  const gl = {
    TEXTURE0:0, TEXTURE24:24, TEXTURE_2D_ARRAY:35866, FRAMEBUFFER_COMPLETE:1,
    createTexture: () => ({}),
    createFramebuffer: () => ({}),
    activeTexture(unit) { this.unit = unit },
    bindTexture(type,tex) {
      assert.equal(type,this.TEXTURE_2D_ARRAY)
      assert.equal(this.unit,24)
      this.tex = tex
    },
    texStorage3D() {}, texParameteri() {},
    bindFramebuffer(_,fb) { this.fb = fb },
    framebufferTextureLayer(_,slot,tex) { this.fb.tex = tex },
    checkFramebufferStatus: () => 1,
    clear() { clears.push(this.fb.tex) },
    viewport() {},
    uniform1f(name,value) { this[name] = value },
    drawArrays() {
      assert.notEqual(this.fb.tex,this.tex)
      draws.push({from:this.tex,to:this.fb.tex,time:this.burnStep,dose:this.exposure})
    }
  }
  const renderer = {gl,settings:{smoke:35},scene:'brick',use() {}}
  const state = {speed:1,paused:false}
  const film = new Deposits(gl,()=>({burnStep:'burnStep',exposure:'exposure',phase:'phase'}))
  const update = dt => film.update(renderer,dt,state)
  update(0)
  return {gl,renderer,state,draws,clears,film,update}
}

test('exposure follows burn speed and smoke changes without increasing draw frequency', () => {
  const {renderer,state,draws,update} = setup()
  update(.1)
  renderer.settings.smoke = 70
  state.speed = 10
  update(.1)
  assert.equal(draws.length,1)
  assert.equal(draws[0].time,1.1)
  assert.equal(draws[0].dose,2.1)
  for (let i=0;i<60;i++) update(1/60)
  assert.equal(draws.length,6)
  for (const {time,dose} of draws.slice(1)) {
    assert.ok(Math.abs(time-2)<1e-8)
    assert.ok(Math.abs(dose-4)<1e-8)
  }
})

test('pausing, a clean burn and quality changes preserve the existing deposit map', () => {
  const {gl,renderer,state,draws,clears,film,update} = setup()
  update(.2)
  const current = film.current
  state.paused = true
  update(1)
  state.paused = false
  renderer.settings.smoke = 0
  update(1)
  renderer.settings.quality = 'quality'
  renderer.settings.smoke = 35
  update(0)
  assert.equal(film.current,current)
  assert.equal(draws.length,1)
  assert.equal(clears.length,1)
  update(.2)
  assert.equal(draws[1].time,.2)
  assert.equal(draws[1].from,current.tex)
  assert.equal(draws[1].to,draws[0].from)
  assert.equal(gl.tex,film.current.tex)
  assert.equal(gl.unit,gl.TEXTURE0)
})

test('restart and changing the displayed hearth clear even a paused fire', () => {
  const {renderer,draws,clears,film,update} = setup()
  update(.2)
  update(.15)
  film.restart()
  update(0)
  assert.equal(clears[1],film.current.tex)
  update(.1)
  assert.equal(draws.length,1)
  renderer.scene = 'toy'
  update(1)
  renderer.scene = 'steel'
  update(0)
  assert.equal(clears.at(-1),film.current.tex)
  update(.1)
  assert.equal(draws.length,1)
  update(.1)
  assert.equal(draws[1].dose,.2)
})
