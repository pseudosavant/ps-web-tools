// Reproduce the rational transfer fit and one-dimensional impulse checks.
// Only scalar arithmetic runs here. Use the real renderers for RGB errors.
import assert from 'node:assert/strict'
import { blurStrength } from '../../background-settings.js'
import { gaussian } from '../../longpipe-kernel.js'
import { cubic18, split18, transfer18 } from './blur18.mjs'

function fit(decode) {
  const knee = decode ? .04045 : .0031308
  const curve = x => decode ? ((x+.055)/1.055)**2.4 : 1.055*x**(1/2.4)-.055
  const grid = Array.from({length:4096},(_,i) => {
    const x = knee+(1-knee)*i/4095
    const y = curve(x), z = decode ? x : Math.sqrt(x)
    return { z, y, w:1, factor:1, terms:[1,z,z**2,z**3,-y*z,-y*z**2] }
  })
  // Reweight the linear system towards locations with a large output
  // residual. Use the current denominator to undo cross multiplication.
  let coeff
  for (let step = 0; step < 14; ++step) {
    const rows = Array.from({length:6},(_,i) => Array.from({length:7},(_,j) =>
      grid.reduce((s,r) => s+r.w*r.terms[i]*(j===6?r.y:r.terms[j]),0)))
    for (let i = 0; i < 6; ++i) {
      const pivot = rows[i][i]
      rows[i] = rows[i].map(x => x/pivot)
      for (let j = 0; j < 6; ++j) if (j !== i) {
        const v = rows[j][i]
        rows[j] = rows[j].map((x,k) => x-v*rows[i][k])
      }
    }
    coeff = rows.map(row => row[6])
    let max = 0
    for (const r of grid) {
      r.denom = 1+(coeff[4]*r.z+coeff[5]*r.z**2)
      r.error = Math.abs((r.terms.reduce((s,v,k) => s+v*coeff[k],0)-r.y)/r.denom)
      max = Math.max(max,r.error)
    }
    for (const r of grid) {
      r.factor *= Math.max(.01,r.error/max)**.7
      r.w = r.factor/r.denom**2
    }
  }
  // Add a linear function of z to hit the two endpoints. Multiplying
  // it by the denominator keeps the numerator at degree three.
  const [a,b,c,d,e,f] = coeff
  const value = z => (((d*z+c)*z+b)*z+a)/((f*z+e)*z+1)
  const z0 = decode ? knee : Math.sqrt(knee)
  const start = (decode?knee/12.92:knee*12.92)-value(z0)
  const end = 1-value(1)
  const slope = (end-start)/(1-z0), intercept = end-slope
  return [a+intercept,b+intercept*e+slope,c+intercept*f+slope*e,d+slope*f,e,f]
}

// Endpoint-constrained cubic. A line through the endpoints plus a
// quadratic with those two roots times a fitted line gives two unknowns.
function fitCubic(decode) {
  const lower = decode ? (.04045+.055)/1.055 : .0031308
  const curve = x => decode ? x**2.4 : 1.055*x**(1/2.4)-.055
  const power = decode ? .5 : .25, k = decode ? 4 : 0
  const knee = lower**power
  const slope = (1-curve(lower)/knee**k)/(1-knee)
  const data = Array.from({length:4096},(_,i) => {
    const x = lower+(1-lower)*i/4095, y = x**power, f = curve(x)
    const a = y**k*(y-knee)*(y-1)
    const z = f - (1-slope+slope*y)*y**k
    const w = decode ? (1.055/2.4)*f**(1/2.4-1) : 1
    return {a,b:a*y,z,w,u:w*w}
  })
  const dot = (v,w) => data.reduce((s,r) => s+r.u*r[v]*r[w],0)
  let p = 0, q = 0
  for (let step = 0; step < 20; ++step) {
    const aa = dot('a','a'), ab = dot('a','b'), bb = dot('b','b')
    const az = dot('a','z'), bz = dot('b','z')
    const det = aa*bb-ab*ab
    p = (az*bb-bz*ab)/det
    q = (aa*bz-az*ab)/det
    let max = 0
    for (const r of data) {
      r.error = Math.abs(r.a*p+r.b*q-r.z)*r.w
      max = Math.max(max,r.error)
    }
    for (const r of data) r.u *= Math.max(.01,r.error/max)**.7
  }
  return [1-slope+p*knee,slope-p*(1+knee)+q*knee,p-q*(1+knee),q]
}

function impulse(taps, radius) {
  // Fold the symmetric taps onto the nonnegative axis.
  const values = new Float64Array(25)
  values[0] = taps[0]
  for (let i = 1; i <= taps[1]; ++i) {
    const pos = taps[i*4+1]*radius
    const x = Math.floor(pos)
    values[x] += taps[i*4]*2*(1+x-pos)
    values[x+1] += taps[i*4]*2*(pos-x)
  }
  return values
}

for (const direction of ['decode','encode']) {
  const coeff = fit(direction==='decode')
  const cubic = fitCubic(direction==='decode')
  console.log(direction,coeff,'cubic',cubic)
  assert.ok(cubic.every((v,i) => Math.abs(v-cubic18[direction][i])<1e-7))
  assert.ok(coeff.every((v,i) => Math.abs(v-transfer18[direction][i])<.00001))
}
for (const h of [720,1080]) {
  for (const [strength,scale] of Object.entries(blurStrength)) {
    const sigma = Math.max(2, Math.round(h/96))*scale
    const distance = Array.from({length:12},(_,i) => {
      const radius = 1-i*.05
      const a = impulse(gaussian(sigma),radius)
      const b = impulse(split18(sigma),radius)
      return a.reduce((sum,v,k) => sum+.5*Math.abs(v-b[k]),0)
    })
    console.log(h,strength,'full',distance[0].toFixed(6),'max',Math.max(...distance).toFixed(6))
  }
}
