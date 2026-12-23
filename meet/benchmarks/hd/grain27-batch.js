// Directly exercise the real I420 upload and the real final shader.
// All distances use code values, not squared linear-light intensities.
let w, h, plane, left, top
const width = 896, height = 360
const round = n => +n.toFixed(4)
const rms = (sum, n) => round(Math.sqrt(sum/Math.max(1,n)))
const y = (buf,i) => .299*buf[i] + .587*buf[i+1] + .114*buf[i+2]

function chart(frame) {
  const data = new Uint8Array(plane*1.5)
  data.fill(96,0,plane)
  data.fill(128,plane)
  const origin = top*w+left
  const direction = frame%24
  const pos = 340 + (direction < 12 ? direction : 24-direction)*6
  for (let j=0;j<height;j++) {
    const row = origin + j*w
    // Three columns. Flat gray, moving steps and fine texture.
    data.fill(j<180 ? 64:98, row,row+256)
    data.fill(j<180 ? 155:110,row+pos,row+pos+88)
    for (let i=512;i<width;i++) {
      const period = i<640 ? 2 : i<768 ? 4 : 8
      const contrast = j<120 ? 7 : j<240 ? 16 : 32
      const offset = (i+(j>=180 ? frame : 0)) % period
      data[row+i] = 106+(offset<period/2 ? -contrast:contrast)
    }
    const u = plane + (top+j>>1)*(w>>1) + (left>>1)
    if (j>=90 && j<180) data.fill(154,u,u+128)
    if (j>=270) data.fill(106,u+plane/4,u+plane/4+128)
  }
  return data
}

function corrupt(data,amount,n,kind) {
  if (!amount) return data
  const dest = data.slice()
  let seed = (n+1337)*31
  function rand() {
    seed = Math.imul(seed,1664525)+1013904223|0
    return (seed>>>16)/65536-.5
  }
  if (kind==='sensor'||kind==='dim') {
    // Brightness noise is shared across channels. Vary its magnitude with luma
    // and add an independent, broader component to each 4:2:0 color plane.
    const dim=kind==='dim'
    for(let j=0;j<h;j++){
      for(let x=0;x<w;x++){
        const i=j*w+x
        const dark=1-dest[i]/255
        const local=amount*(dim ? .8+dark*.65 : .65+dark*.45)
        const noise=(rand()+rand()+rand())*local*2
        dest[i]=Math.round(Math.min(235,Math.max(16,dest[i]+noise)))
      }
    }
    for(let start=plane;start<dest.length;start+=plane/4){
      for(let j=0;j<h/2;j+=4)for(let x=0;x<w/2;x+=4){
        const blotch=(rand()+rand()+rand())*amount*(dim?1.6:.85)
        for(let yy=0;yy<4;yy++)for(let xx=0;xx<4;xx++){
          const i=start+(j+yy)*(w/2)+x+xx
          const noise=(rand()+rand()+rand())*amount*(dim?2.2:1.4)
          dest[i]=Math.round(Math.min(240,Math.max(16,dest[i]+noise+blotch)))
        }
      }
    }
    return dest
  }
  const rgb = kind !== 'luma'
  const wide = kind === 'blotches'
  const start = kind==='chroma' ? plane : 0
  const end = rgb ? dest.length : plane
  for (let i=start;i<end;i++) {
    const noise = (rand()+rand()+rand()) * (wide && i>=plane ? amount*3 : amount*2)
    dest[i] = Math.min(255,Math.max(0,Math.round(dest[i]+noise)))
  }
  if (wide) {
    for (let i=plane;i<end;i+=4) {
      const k = i-(Math.floor((i-plane)/(w/2))%4)*(w/2)
      dest.fill(dest[k],i,i+4)
    }
  }
  return dest
}

export async function renderer(mode,api) {
  const path = (mode==='release'||mode==='spatial') ? './' : './'+(['off','score'].includes(mode) ? 'old':mode)+'/'
  const {createGpuEffect} = await import(path+'longpipe-'+api+'.js')
  const gpu = api==='webgpu'
  let noise = mode==='off' ? undefined : (await import(path+'longpipe-noise.js'))[gpu?'noiseWGSL':'noiseGLSL']
  if (mode==='score') {
    const body = gpu ? 'if (grain >= 0.) { return vec3f(grain); }' : 'if (grain >= 0.) return vec3(grain);'
    noise = {...noise,fragment:noise.fragment.replace('if (grain <= 0.)',body+' if (grain <= 0.)')}
  }
  return createGpuEffect({mode:'off',width:448,height:256,noise,temporalDenoise:mode==='release'||(mode.startsWith('kernel-')&&!mode.endsWith('-spatial')),meter:{due:()=>false}})
}

function makeFrame(data,n) {
  return new VideoFrame(data,{format:'I420',codedWidth:w,codedHeight:h,timestamp:Math.round(n*1e6/30)})
}

function measurements(real) {
  let sq=0,count=0,luma=0,chroma=0,change=0,changed=0,pixels=0,jitter=0,pairs=0
  let grid=0,gridRef=0,high=0,highRef=0,lag=0,moving=0,drag=0,dragRef=0,perFrame=0
  let last
  let quiet=0, flats=0, pulse=0, brightness=0, noise=0, shifts=0, hard=0, hardRef=0
  return {
    add(ref,actual,raw,prev,marked=false) {
      const same=new Float32Array(width*height)
      for(let j=4;j<height-4;j++) for(let x=4;x<width-4;x++){
        if(j<24 && x<120 && marked) continue
        const k=j*width+x,i=4*k
        const base=y(ref,i),out=y(actual,i),dy=out-base
        const r=actual[i]-ref[i],g=actual[i+1]-ref[i+1],b=actual[i+2]-ref[i+2]
        const error=(r*r+g*g+b*b)/3
        const shift=(actual[i]-raw[i])**2+(actual[i+1]-raw[i+1])**2+(actual[i+2]-raw[i+2])**2
        change+=shift/3
        if (shift>3) changed++
        pixels++
        same[k]=dy
        if(real || (x<250 && j%90>4 && j%90<85)){
          sq+=error
          luma+=dy*dy
          chroma+=((r-dy)**2+(b-dy)**2)*.5
          count++
          if (last && prev) {
            jitter+=(dy-last[k])**2
            pairs++
          }
        }
        if(!real && x>=520 && j<116){
          const opposite=y(ref,i+4), target=base-opposite
          grid+=(out-y(actual,i+4))*target
          gridRef+=target*target
        }
        const gradient=base-y(ref,i+4)
        if(Math.abs(gradient)>20){
          high+=(out-y(actual,i+4))*gradient
          highRef+=gradient*gradient
        }
        if(prev){
          const step=y(prev,i)-base
          if (Math.abs(step)<=3 && Math.abs(gradient)<4 && Math.abs(base-y(ref,i+width*4))<4) {
            quiet+=error
            pulse+=(dy-last[k])**2
            brightness+=dy*dy
            noise+=step*step
            shifts+=(step+last[k]-dy)**2
            flats++
          }
          if(Math.abs(step)>28){
            hard+=step*dy
            hardRef+=step*step
          }
          if(Math.abs(step)>8 && (real || (x>260 && x<500))){
            lag+=dy*dy
            moving++
            drag+=step*dy
            dragRef+=step*step
          }
        }
      }
      last=same
      perFrame++
    },
    summary:()=>({frames:perFrame,rgb:rms(sq,count),luma:rms(luma,count),color:rms(chroma,count),
      flicker:rms(jitter,pairs),changes:rms(change,pixels),altered:round(changed/pixels),
      faint:gridRef?round(grid/gridRef):null,edge:highRef?round(high/highRef):null,
      staticRgb:rms(quiet,flats),staticY:rms(brightness,flats),pulse:rms(pulse,flats),staticPixels:flats,
      inputStep:rms(noise,flats),outputStep:rms(shifts,flats),hardTrail:hardRef?round(hard/hardRef):null,
      motion:rms(lag,moving),trail:dragRef?round(drag/dragRef):null})
  }
}

const rawFrames = new Map()
async function loadFrame(k) {
  if (!rawFrames.has(k)) {
    const arr = new Uint8Array(await (await fetch('./i420/'+k)).arrayBuffer())
    if (rawFrames.size >= 32) rawFrames.delete(rawFrames.keys().next().value)
    rawFrames.set(k,arr)
  }
  return rawFrames.get(k)
}
export async function batch({api,amount,modes,count,real,start,stride,gain,kind,task,duration,rate,height:inputHeight}){
  h=inputHeight
  w=h*16/9
  plane=w*h
  left=(w-width)/2
  top=(h-height)/2
  const levels = new Float32Array([gain,gain,gain,(1-gain)*.41])
  const canvas = new OffscreenCanvas(width,height)
  const ctx = canvas.getContext('2d',{alpha:false,willReadFrequently:true})
  const read = async (effect,frame) => {
    const output = await effect.render(frame,.15,undefined,levels)
    ctx.drawImage(output,-left,-top)
    output.close()
    return ctx.getImageData(0,0,width,height).data
  }
  const rtc=task==='rtc' && await import('./rtc.js')
  const series = []
  for (let i=0;i<count;i++) {
    const k=start+i*stride
    const data = real ? (await loadFrame(k)).slice() : chart(k)
    if (kind==='dim') {
      // Compress the scene into a narrow input range before noise and
      // correction. Leave the shared source untouched across cases.
      for(let p=0;p<plane;p++) data[p]=Math.round(24+data[p]*.59)
      for(let p=plane;p<data.length;p++) data[p]=Math.round(128+(data[p]-128)*.59)
    }
    if(rtc)rtc.stamp(data,w,left,top,i)
    const noisy = kind === 'matched'
      ? new Uint8Array(await (await fetch('./matched/'+k)).arrayBuffer())
      : corrupt(data,amount,i,kind)
    series.push({ref:makeFrame(data,i),input:makeFrame(noisy,i)})
  }
  if(task==='timing') {
    const times=await timing(api,modes,series,levels)
    for(const item of series) {
      item.ref.close()
      item.input.close()
    }
    return times.map(row=>({api,real,amount,...row}))
  }
  const raw=await renderer('off',api)
  if(task==='quality'||rtc) for (const item of series) {
    item.clean = await read(raw,item.ref)
    item.noisy = amount ? await read(raw,item.input) : item.clean
  }
  raw.close()
  const results=[]
  for(const mode of modes) {
    const model=await renderer(mode,api)
    const stats = measurements(real)
    const scores=[]
    const decoded=rtc && await rtc.deliver({series,model,levels,w,h,left,top,width,height,stats,ms:duration,rate})
    if(task==='quality'){
      let prev
      for (const item of series) {
        const output = mode==='off' ? item.noisy : await read(model,item.input)
        if(mode==='split-probe') scores.push([output[0]/8,output[1]/8])
        else if (mode==='score') scores.push(round(output[0]/255))
        else stats.add(item.clean,output,item.noisy,prev)
        prev=item.clean
      }
    }
    await model.sync()
    model.close()
    const summary=scores.length ? {scores} : stats.summary()
    results.push({api,height:h,real,kind,gain,amount,mode,...decoded,...summary})
  }
  for (const frame of series) {
    frame.ref.close()
    frame.input.close()
  }
  return results
}

async function timing(api,modes,series,levels) {
  const results=modes.map(mode=>({mode,times:[]}))
  // Alternate forward and reverse order on each pass. A capped number
  // of effects can coexist on one device.
  if (modes.length>10) throw Error('Use a smaller timing group')
  const effects=[]
  for(const mode of modes) effects.push(await renderer(mode,api))
  const order=effects.map((_,i)=>i)
  const span=series.length
  for(let cycle=-3;cycle<16;cycle++){
    order.reverse()
    for(const i of order){
      const effect=effects[i]
      const inputs = series.map(({input}, n) =>
        new VideoFrame(input, {timestamp:Math.round(((cycle+3)*span+n)*1e6/30)}))
      const start=performance.now()
      for (const frame of inputs) {
        const output=await effect.render(frame,.15,undefined,levels)
        output.close()
        frame.close()
      }
      const submitted=performance.now()
      await effect.sync()
      const end=performance.now()
      const {gpu={}}=await effect.timing?.() ?? {}
      if(cycle>=0) results[i].times.push({cycle,ms:round((end-start)/span),
        submit:round((submitted-start)/span), finish:round((gpu.composite||0)/span),
        convert:round((gpu.convert||0)/span),gpu:round(Object.values(gpu).reduce((a,b)=>a+b,0)/span)})
    }
  }
  effects.forEach(effect=>effect.close())
  return results.map(r=>{
    const median=key=>r.times.map(t=>t[key]).sort((a,b)=>a-b)[r.times.length>>1]
    return {...r,...Object.fromEntries(['ms','submit','finish','convert','gpu'].map(k=>[k,median(k)]))}
  })
}

// Use generated I420 frames. Check the real shader programs and history
// lifetime, including grain alone with no contrast or white-balance buffer.
export async function checkGrain(api) {
  const {createGpuEffect}=await import('./longpipe-'+api+'.js')
  const noise=(await import('./longpipe-noise.js'))[api==='webgpu'?'noiseWGSL':'noiseGLSL']
  const create=temporalDenoise=>createGpuEffect({mode:'off',width:448,height:256,noise,temporalDenoise})
  const spatial=await create(false)
  const release=await create(true)
  const off=await createGpuEffect({mode:'off',width:448,height:256,meter:{due:()=>false}})
  const neutral=new Float32Array([1,1,1,0])
  const canvas=new OffscreenCanvas(160,128)
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  const read=bitmap=>{
    ctx.drawImage(bitmap,-96,-64)
    bitmap.close()
    return ctx.getImageData(0,0,160,128).data
  }
  const difference=(a,b)=>a.reduce((n,v,i)=>n+Math.abs(v-b[i]),0)
  function assert(ok,label){if(!ok)throw Error(api+' '+label)}
  const frames=[]
  function make(w,h,stamp,center=92,seed=200) {
    const data=new Uint8Array(w*h*3/2)
    for(let i=0;i<data.length;i++){
      seed=Math.imul(seed,1664525)+1013904223|0
      data[i]=(i<w*h?center:128)+(seed>>>28)-8
    }
    const frame=new VideoFrame(data,{format:'I420',codedWidth:w,codedHeight:h,timestamp:stamp})
    frames.push(frame)
    return frame
  }
  try {
    const a=make(1280,720,0), b=make(1280,720,33333,92,123)
    const want=read(await spatial.render(b))
    const input=read(await off.render(b,.15,undefined,neutral))
    assert(difference(input,want)>input.length*.6,'filter inactive')
    assert(difference(read(await release.render(b)),want)===0,'first history not empty')
    const sample=async()=>{
      release.resetHistory()
      const first = await release.render(a)
      first.close()
      return read(await release.render(b))
    }
    const change=difference(await sample(),want)
    if(api==='webgpu')assert(change>1000,'no temporal effect')
    else assert(!change,'unexpected WebGL history')
    release.resetHistory()
    assert(!difference(read(await release.render(b)),want),'reset kept a prior color')
    const gap=make(1280,720,500000,92,123)
    assert(!difference(read(await release.render(gap)),want),'camera gap kept a prior color')
    assert(!difference(read(await release.render(b)),want),'clock reversal kept a prior color')
    const cut=make(1280,720,66666,206)
    const after=read(await release.render(cut))
    assert(!difference(after,read(await spatial.render(cut))),'hard cut trailed')
    const portrait=make(720,1280,99999)
    assert(!difference(read(await release.render(portrait)),read(await spatial.render(portrait))),'rotation kept a prior color')
    const small=make(960,540,133332)
    assert(!difference(read(await release.render(small)),read(await off.render(small,.15,undefined,neutral))),'below threshold')
    await Promise.all([release.sync(),spatial.sync(),off.sync()])
    return {api,change,pass:true}
  } finally {
    frames.forEach(frame=>frame.close())
    for(const effect of [release,spatial,off])effect.close()
  }
}
