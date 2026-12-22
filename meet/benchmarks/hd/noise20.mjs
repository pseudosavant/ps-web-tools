// Local synthetic input and a fixed mask. Run from meet. Never opens a camera.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = 'http://127.0.0.1:4173/meet/'
const baseline = 'f3abffed20c513c570af28539133ef1f08070de4'
const smoke = process.argv.includes('--smoke')
const assets = new Map()
for (const name of ['webgl','webgpu','network','kernel','detail']) {
  const file = 'longpipe-' + name + '.js'
  const prior = execFileSync('git',['show',baseline + ':meet/' + file],{encoding:'utf8'})
  assets.set('old/'+file,prior)
  const code = await readFile(file,'utf8')
  for (const [key,gain,lo,hi] of [['careful','.60','.00025','.0018'],['moderate','.67','.0006','.004'],['strong','.78','.0008','.006']]) {
    const trial=code.replace('.67 * (1. - smoothstep(.00025, .0018',gain+' * (1. - smoothstep('+lo+', '+hi)
    if(name==='webgpu'||name==='webgl') assert.notEqual(trial,code)
    assets.set(key+'/'+file,trial)
  }
  for (const amount of [.25,.5,.75,'chroma','local']) {
    // Prototype a range-limited spatial correction using the current
    // segmentation input, already available in the mask's GBA channels.
    let src = code
    if (name==='webgpu') {
      const target = 'return vec4f(textureLoad(camera, vec2u(p.xy), 0).rgb, 1.);'
      assert.ok(code.includes(target))
      src = code.replace(target,`
        let original = textureLoad(camera, vec2u(p.xy), 0).rgb;
        let guide = ${amount==='local' ? `(textureSampleLevel(camera, linear, uv + vec2f(.5,.5)/size, 0.).rgb +
          textureSampleLevel(camera, linear, uv - vec2f(.5,.5)/size, 0.).rgb +
          textureSampleLevel(camera, linear, uv + vec2f(.5,-.5)/size, 0.).rgb +
          textureSampleLevel(camera, linear, uv - vec2f(.5,-.5)/size, 0.).rgb)*.25` : 'textureSampleLevel(mask, linear, uv, 0.).gba'};
        let diff = guide - original;
        let k = ${typeof amount==='number'?amount:.7} * (1. - smoothstep(.001, .012, dot(diff, diff)));
        return vec4f(original + k * (diff ${amount==='chroma'?'- .7 * dot(diff,vec3f(.2126,.7152,.0722))':''}), 1.);`)
    }
    if (name==='webgl') {
      const target = 'if (a >= 1.) { result = vec4(rgb, 1.); return; }'
      assert.ok(code.includes(target))
      src = code.replace(target,`if (a >= 1.) {
        vec2 halfPixel = .5/vec2(textureSize(source,0));
        vec3 diff = ${amount==='local'?`(textureLod(source,p+halfPixel,0.).rgb +
          textureLod(source,p-halfPixel,0.).rgb +
          textureLod(source,p+vec2(halfPixel.x,-halfPixel.y),0.).rgb +
          textureLod(source,p+vec2(-halfPixel.x,halfPixel.y),0.).rgb)*.25`:'textureLod(matte, p, 0.).gba'} - rgb;
        float k = ${typeof amount==='number'?amount:.7} * (1. - smoothstep(.001, .012, dot(diff, diff)));
        result = vec4(rgb + k * (diff ${amount==='chroma'?'- .7 * dot(diff,vec3(.2126,.7152,.0722))':''}), 1.);
        return;
      }`)
    }
    assets.set('spatial'+amount+'/'+file,src)
  }
}

async function trial({api,height,level,smoke,variants,verify}) {
  const {createTemporalMatte} = await import('./background-models.js')
  const {blurStrength} = await import('./background-settings.js')
  const {WebGLBackend,WebGPUBackend} = await import('./vendor/background-effects/longpipe/model.js')
  const width = height*16/9
  const strength = blurStrength[level]
  const w = 384, h = 192
  const src = new OffscreenCanvas(width,height).getContext('2d', {alpha:false})
  const dst = new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
  const x0 = width/2-w/2, y0 = height/2-h/2
  src.fillStyle='#888'
  src.fillRect(0,0,width,height)
  class TierModel {
    constructor(gpu, {w,h}) {
      const mask = new Float32Array(4*w*h)
      for (let y=0;y<h;y++) for (let x=w/2;x<w;x++) mask[4*(x+y*w)] = 1
      this.output=gpu.tensor(h,w,4,mask)
    }
    run() {}
  }
  const config = {lib:{WebGLBackend,WebGPUBackend,TierModel},width:448,height:256,
    mode:'blur',background:null,weights:{},config:{},createTemporalMatte}
  const count=smoke?5:22
  const clean = new Float32Array(w*h)
  let seed=12345
  const random=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)-.5
  const tile = new Float32Array(w*h/16)
  const image=src.createImageData(w,h)
  function noise(n) {
    for (let i=0;i<tile.length;i++) tile[i]=random()*11
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      const i=y*w+x
      // Flat regions, fine texture and a moving low or high contrast edge.
      const value=x>=w/2 ? (y<96 ? 128 : 128+10*Math.cos(x*2)+38*Math.sin(x*.12)) :
        y<96 ? (x<95?52:160) : 90 + (x<40+5*n ? (y<144?18:110):0)
      clean[i]=value
      const base=value + (random()+random()+random())*12 + tile[(y>>2)*(w/4)+(x>>2)]
      for (let k=0;k<3;k++) image.data[i*4+k]=base+random()*10
      image.data[i*4+3]=255
    }
    src.putImageData(image,x0,y0)
  }
  const effects=[]
  const round=v=>Math.round(v*10000)/10000
  // Keep the history interval independent of expensive readbacks. Batch
  // timings below use the real clock and exclude quality measurement.
  const clock = performance.now.bind(performance)
  let time=0
  Object.defineProperty(performance,'now',{configurable:true,value:()=>time})
  const rows=[]
  async function read(effect,frame) {
    const out = await effect.render(frame,strength)
    try {
      await effect.sync()
      dst.drawImage(out,x0,y0,w,h,0,0,w,h)
      return dst.getImageData(0,0,w,h).data
    } finally { out.close() }
  }
  try {
    for (const name of variants) {
      const path=(name==='release'?'':name+'/')+'longpipe-'+api+'.js'
      const renderer=await import('./'+path)
      const effect=await renderer.createGpuEffect(config)
      effects.push(effect)
      rows.push({api,height,level,name,flat:0,texture:0,sine:0,color:0,flicker:0,dim:0,move:0,hard:0,peak:0,samples:[]})
    }
    const prev=[]
    for (let n=0;n<count;n++) {
      time+=1000/30
      noise(n)
      const frame=await createImageBitmap(src.canvas)
      let ref
      for (const [j,effect] of effects.entries()) {
        const d=await read(effect,frame)
        ref??=d
        const s=rows[j]
        if (n>=3) for (let y=12;y<180;y+=2) for(let x=20;x<w-20;x+=2) {
          const i=y*w+x, k=i*4
          const m=x-(40+5*n)
          const metric=x>=224 ? y<88?'flat':y>=104?'texture':null :
            x<170 && y<76 ? x<80?'dim':x>=110?'flicker':null :
            y>=108 && Math.abs(m)<10 ? y<136?'move':y>=152?'hard':null : null
          if (!metric) continue
          const v=d[k]
          if (metric==='texture') s.sine+=(v-128-38*Math.sin(x*.12))*Math.cos(x*2)
          if (metric==='flat') s.color+=(v-d[k+1])**2
          const err=metric==='flicker'||metric==='dim' ? v-prev[j][k] :
            metric==='move'||metric==='hard' ? v-ref[k] : v-clean[i]
          if (metric==='hard') s.peak=Math.max(s.peak,Math.abs(err))
          s[metric]+=err*err
          s[metric+'N']=(s[metric+'N']??0)+1
        }
        prev[j]=d
      }
      frame.close()
    }
    for (const s of rows) {
      s.sine=round(.2*s.sine/s.textureN)
      s.color=round(Math.sqrt(s.color/s.flatN))
    }
    for (const s of rows) for(const key of ['flat','texture','flicker','dim','move','hard']) {
      s[key]=round(Math.sqrt(s[key]/s[key+'N']))
      delete s[key+'N']
      if (!Number.isFinite(s[key])) throw Error('Missing samples')
    }
    // Hard cut, explicit reset and a long gap must not retain visible color.
    for (const [n,c] of [230,224,228].entries()) {
      time+=n===2?500:33
      src.fillStyle='rgb('+[c,c,c].join(',')+')'
      src.fillRect(0,0,width,height)
      const frame=await createImageBitmap(src.canvas)
      for (const effect of effects) {
        if (n===1) effect.resetHistory()
        const d=await read(effect,frame)
        if(Math.abs(d[4*(48*w+40)]-c)>1) throw Error('Stale history')
      }
      frame.close()
    }
    delete performance.now
    if(verify) return rows
    noise(8)
    const frame=await createImageBitmap(src.canvas)
    const batch=smoke?3:8
    for(let roundIndex=-2;roundIndex<(smoke?2:10);roundIndex++) {
      const order=effects.map((_,i)=>i)
      if(roundIndex%2) order.reverse()
      for(const i of order) {
        const start=clock()
        for(let f=0;f<batch;f++) (await effects[i].render(frame,strength)).close()
        await effects[i].sync()
        if(roundIndex>=0) rows[i].samples.push(round((clock()-start)/batch))
      }
    }
    frame.close()
    for (const s of rows) {
      const v=s.samples.toSorted((a,b)=>a-b)
      s.ms=round(.5*(v[v.length/2-1]+v[v.length/2]))
    }
    return rows
  } finally {
    for(const effect of effects) effect.close()
    delete performance.now
  }
}

const browser = await chromium.launch({executablePath:process.env.CHROME_PATH})
try {
  const page=await browser.newPage({serviceWorkers:'block'})
  page.on('console',m=>{if(m.type()==='error') console.error(m.text())})
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===root) return route.fulfill({body:'<!doctype html>',contentType:'text/html'})
    const path=url.slice(root.length)
    if(!url.startsWith(root)) return route.abort()
    if(assets.has(path)) return route.fulfill({body:assets.get(path),contentType:'text/javascript'})
    if(!/^(?:longpipe-[\w-]+|background-(?:models|settings)|vendor\/background-effects\/longpipe\/[\w-]+)\.js$/.test(path)) return route.abort()
    return route.fulfill({path})
  })
  await page.goto(root)
  for(const api of ['webgpu','webgl']) for(const height of smoke?[720]:[720,1080]) {
    for(const level of smoke?['low']:['very-low','low','medium']) {
      const variants=['old','release']
      if(level!=='medium' && height===720) variants.push('careful','moderate','strong')
      if(level==='low' && height===1080) variants.push('spatial0.25','spatial0.5','spatial0.75','spatialchroma','spatiallocal')
      const rows=await page.evaluate(trial,{api,height,level,smoke,variants,verify:process.argv.includes('--verify')})
      for(const row of rows) console.log(JSON.stringify({...row,browser:browser.version()}))
    }
  }
} finally {await browser.close()}
