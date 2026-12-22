// Synthetic background only. Use the actual WebGL compositor with zero
// foreground coverage. There is no model download or media permission.
import { createTemporalMatte } from '../../background-models.js'
import { blurStrength } from '../../background-settings.js'
import { createGpuEffect } from '../../longpipe-webgl.js'
import { WebGLBackend } from '../../vendor/background-effects/longpipe/model.js'

const id = name=>document.getElementById(name)
const width = 224, height = 140, count = 24
const outputs = ['single','stable'].map(key=>id(key).getContext('2d'))
const play = id('play'), level = id('level'), changes = id('changes')
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const cache = new Map()
let loading = false
let playing = !motion.matches, index = 0, step = 1, timer, stopAt, current

class TierModel {
  constructor(gpu, { w,h }) {
    this.output = gpu.tensor(h,w,4,new Float32Array(4*w*h))
  }
  run() {}
}

function room() {
  const c = new OffscreenCanvas(1280,720).getContext('2d',{alpha:false,willReadFrequently:true})
  c.fillStyle = '#637d9b'
  c.fillRect(0,0,1280,720)
  c.translate(528,290)
  function box(color,x,y,w,h) {
    c.fillStyle = color
    c.fillRect(x,y,w,h)
  }
  function oval(color,x,y,a,b,angle=0) {
    c.fillStyle = color
    c.beginPath()
    c.ellipse(x,y,a,b,angle,0,Math.PI*2)
    c.fill()
  }
  const light = c.createRadialGradient(173,75,10,173,75,97)
  light.addColorStop(0,'#fac791')
  light.addColorStop(1,'#637d9b')
  box(light,60,-30,240,200)
  box('#254064',-30,-40,35,211)
  box('#e8ddc9',19,12,57,69)
  box('#375678',24,17,47,59)
  oval('#f1a66b',50,40,12,12)
  oval('#6d91aa',34,65,15,10)
  box('#81afbd',24,62,47,14)
  box('#263856',-40,118,330,65)
  box('#b88162',-40,113,330,8)
  for (const [x,hue,n] of [[8,'#b35c4e',21],[15,'#c7a36e',27],[23,'#99adb6',24],[33,'#38486c',19]]) {
    box(hue,x,113-n,8,n)
  }
  oval('#22575f',78,87,5,17,-.75)
  oval('#306d64',90,86,6,17,.6)
  oval('#183d4c',75,97,7,15,-1.3)
  box('#b66a53',73,94,24,19)
  box('#72524c',171,68,5,41)
  oval('#7d5351',174,110,16,4)
  c.fillStyle = '#fbe4ba'
  c.beginPath()
  c.moveTo(158,38)
  c.lineTo(189,38)
  c.lineTo(202,75)
  c.lineTo(145,75)
  c.fill()
  const tile = c.getImageData(496,258,width+64,height+64)
  const clean = tile.data.slice()
  return n=>{
    let seed = 37271+n*643
    const random = ()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)-.5
    for (let y=0; y<tile.height; y+=4) for (let x=0; x<tile.width; x+=4) {
      const patch = random()*11
      for (let j=0; j<4; j++) for (let i=0; i<4; i++) {
        const p = 4*((y+j)*tile.width+x+i)
        const signal = patch+(random()+random()+random())*12
        for (let k=0; k<3; k++) tile.data[p+k] = clean[p+k]+signal+random()*10
      }
    }
    c.putImageData(tile,496,258)
    return createImageBitmap(c.canvas)
  }
}

async function render(strength) {
  const source = room()
  const crop = new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
  const effect = await createGpuEffect({ lib:{WebGLBackend,TierModel}, width:448,height:256,
    mode:'blur',weights:{},config:{},createTemporalMatte })
  try {
    const sides = [[],[]]
    const energy = [0,0]
    for (let pass=0; pass<2; pass++) {
      let prior
      for (let n=-4; n<count; n++) {
        if (document.hidden) throw Error('Hidden')
        if (!pass || n===-4) effect.resetHistory()
        const frame = await source(n)
        let out
        try {
          out = await effect.render(frame,strength)
          await effect.sync()
          crop.drawImage(out,528,290,width,height,0,0,width,height)
        } finally {
          frame.close()
          out?.close()
        }
        const pixels = crop.getImageData(0,0,width,height)
        if (n>=0) {
          const delta = crop.createImageData(width,height)
          for (let i=0; i<pixels.data.length; i+=4) {
            let d = 0
            for (let k=0; k<3; k++) {
              const diff = pixels.data[i+k]-prior.data[i+k]
              energy[pass] += diff*diff
              d += Math.abs(diff)
            }
            delta.data[i] = 10+d*14
            delta.data[i+1] = 27+d*10
            delta.data[i+2] = 56+d*7
            delta.data[i+3] = 255
          }
          sides[pass].push({ pixels,delta })
        }
        prior = pixels
      }
    }
    if (!energy[0]) throw Error('No visible color changes')
    return { sides, reduction:Math.round(100*(1-Math.sqrt(energy[1]/energy[0]))) }
  } finally { effect.close() }
}

function paint() {
  for (const [side,ctx] of outputs.entries()) {
    const sample = current.sides[side][index]
    ctx.putImageData(changes.checked ? sample.delta : sample.pixels,0,0)
  }
}

function playback(enabled) {
  clearInterval(timer)
  playing = enabled
  play.textContent = enabled ? 'Pause' : 'Play'
  if (!enabled || !current) return
  stopAt = performance.now()+20000
  timer = setInterval(()=>{
    if (performance.now()>=stopAt) return playback(false)
    if (index+step<0 || index+step>=count) step = -step
    index += step
    paint()
  },1000/15)
}

async function show() {
  if (loading || document.hidden) return
  loading = true
  const focused = document.activeElement === level
  clearInterval(timer)
  play.disabled = changes.disabled = level.disabled = true
  id('status').textContent = 'Preparing a short WebGL 2 comparison…'
  const key = level.value
  try {
    if (!cache.has(key)) cache.set(key,await render(blurStrength[key]))
    current = cache.get(key)
    index = 0
    step = 1
    paint()
    const { reduction } = current
    id('status').textContent = reduction===0 ? 'No measurable difference on this loop.' :
      Math.abs(reduction)+'% '+(reduction>0?'less':'more')+' frame-to-frame variation on this loop.'
    play.disabled = changes.disabled = level.disabled = false
    if (focused && document.activeElement === document.body) level.focus({ preventScroll:true })
    playback(playing && !document.hidden)
  } catch {
    id('status').textContent = document.hidden ? 'Paused while the page is hidden.' :
      'This comparison needs WebGL 2 with floating-point texture support.'
    for (const ctx of outputs) ctx.clearRect(0,0,width,height)
    current = undefined
    playback(false)
  } finally {
    loading = false
  }
}

changes.onchange = ()=>{
  id('hint').textContent = changes.checked ?
    'Brighter pixels changed more from the previous frame. Both sides use the same scale.' :
    'Each view shows the same 224 × 140 area from a synthetic 720p frame.'
  paint()
}
play.onclick = ()=>playback(!playing)
level.onchange = show
motion.onchange = ()=>{ if (motion.matches) playback(false) }
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) playback(false)
  else if (!current) void show()
})
window.addEventListener('pagehide',()=>playback(false))
await show()
