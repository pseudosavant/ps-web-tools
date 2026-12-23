// Compare scaled camera imports to browser drawImage on the same frames.
// Test a luma ramp, fine lines, color changes and a local recording.
// Report aggregate differences only. Quality readback is outside the timer.
export async function scaled(real, count) {
  const w=1920,h=1080,size=w*h
  const target={width:1280,height:720}
  const modes = ['canvas','linear','loads']
  const levels = new Float32Array([1,1,1,0])
  const canvas = new OffscreenCanvas(target.width,target.height)
  const ctx = canvas.getContext('2d',{alpha:false})
  const out = new OffscreenCanvas(target.width,target.height)
  const read = out.getContext('2d',{willReadFrequently:true})
  const frames=[]
  const effects=[]
  const values=modes.map(mode=>({mode,real,different:0,total:0,peak:0,greater:0,low:255,high:0,signatures:[],channels:0,ms:[],submit:[]}))
  function chart(n) {
    const bytes=new Uint8Array(size*1.5)
    for(let i=0;i<size;i++) {
      const x=i%w, y=Math.floor(i/w)
      bytes[i]=y<h/3 ? 16+x*219/w : y<h*2/3 ? 60+(x+n)%2*110 : 64+Math.floor((x+y+n)%96/48)*104
    }
    for(let i=0;i<size/4;i++) {
      const x=i%(w/2), y=Math.floor(i/(w/2))
      bytes[size+i]=96+(x+n)%64
      bytes[size*5/4+i]=100+(y+n)%56
    }
    return bytes
  }
  for(let i=0;i<count;i++){
    const bytes=real?await (await fetch('./i420/'+(90+i))).arrayBuffer():chart(i)
    frames.push(new VideoFrame(bytes,{timestamp:i*33333,codedWidth:w,codedHeight:h,format:'I420'}))
  }
  for (const mode of modes) {
    const prefix=mode==='canvas'?'./':'./'+mode+'/'
    const {createGpuEffect} = await import(prefix+'longpipe-webgpu.js')
    effects.push(await createGpuEffect({mode:'off',width:448,height:256,meter:{due:()=>false}}))
  }
  async function render(index, frame) {
    if(!index) {
      ctx.drawImage(frame,0,0,target.width,target.height)
      frame=canvas
    }
    const image=await effects[index].render(frame,.15,target,levels)
    if(image.width!==target.width||image.height!==target.height)throw Error('Wrong scaled size')
    return image
  }
  for(const frame of frames) {
    let ref
    for(let i=0;i<effects.length;i++) {
      const image=await render(i,frame)
      read.drawImage(image,0,0)
      image.close()
      const data=read.getImageData(0,0,target.width,target.height).data
      const item=values[i]
      let signature=0
      for (let p=0;p<data.length;p+=4*113) {
        item.low=Math.min(item.low,data[p])
        item.high=Math.max(item.high,data[p])
        signature=(31*signature+data[p])|0
        if(data[p+3]!==255)throw Error('Non-opaque output')
      }
      item.signatures.push(signature)
      if(!i){ref=data;continue}
      for(let p=0;p<data.length;p++) {
        if((p&3)===3) continue
        const delta=Math.abs(data[p]-ref[p])
        item.channels++
        item.total+=delta
        if(delta)item.different++
        if(delta>4)item.greater++
        item.peak=Math.max(item.peak,delta)
      }
    }
  }
  const order=[0,1,2]
  for(let j=-4;j<24;j++) {
    order.reverse()
    for(const i of order) {
      const t=performance.now()
      for(const frame of frames) (await render(i,frame)).close()
      const mid=performance.now()
      await effects[i].sync()
      if(j>=0){
        values[i].ms.push((performance.now()-t)/count)
        values[i].submit.push((mid-t)/count)
      }
    }
  }
  for(const item of [...frames,...effects]) item.close()
  for(const row of values) {
    if(row.high-row.low < 48 || new Set(row.signatures).size < 2)
      throw Error('No range or no movement '+JSON.stringify(row))
    delete row.signatures
  }
  const median=array=>array.slice().sort((a,b)=>a-b)[array.length>>1]
  return values.map(v=>({...v,mean:v.total/(v.channels||1),fraction:v.greater/(v.channels||1),
    end:median(v.ms),start:median(v.submit),wins:v.ms.filter((t,i)=>t<values[0].ms[i]).length}))
}
