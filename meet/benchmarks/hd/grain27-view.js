// Render a local contact sheet from the existing procedural camera chart.
// No local camera data, permissions, third-party content or network requests.
export async function sheet({api,modes,amount,count}) {
  const {drawing} = await import('./scene.js')
  const {renderer} = await import('./batch.js')
  const draw=drawing()
  const width=400,height=240,w=1280,h=720
  const color=new Float32Array([1,1,1,0])
  const size=w*h
  function frame(data,n) {
    const bytes=new Uint8Array(size*3/2)
    const lum=new Uint8Array(width*height)
    const u=new Uint8Array(width*height/4),v=u.slice()
    for(let j=0;j<height;j+=2) for(let i=0;i<width;i+=2){
      const offset=j*width+i
      let r=0,g=0,b=0
      for(const k of [offset,offset+1,offset+width,offset+width+1]){
        const red=data[4*k],green=data[4*k+1],blue=data[4*k+2]
        r+=red
        g+=green
        b+=blue
        lum[k]=Math.round(16+.257*red+.504*green+.098*blue)
      }
      const index=(j>>1)*(width>>1)+(i>>1)
      u[index]=Math.round(128+(-.148*r-.291*g+.439*b)/4)
      v[index]=Math.round(128+(.439*r-.368*g-.071*b)/4)
    }
    for(const [start,div,src] of [[0,1,lum],[size,2,u],[5*size/4,2,v]]){
      for(let y=0;y<h/div;y++) {
        const from=(y%(height/div))*(width/div)
        for(let x=0;x<w/div;x+=width/div) bytes.set(src.subarray(from,from+Math.min(width/div,(w/div)-x)),start+y*w/div+x)
      }
    }
    return new VideoFrame(bytes,{format:'I420',timestamp:n*33333,codedWidth:w,codedHeight:h})
  }

  const label=mode=>mode==='off'?'Unfiltered':mode==='old'?'Room to Meet 0.8.0':
    mode==='release'?'Room to Meet 0.9.0':'Filter prototype'
  document.documentElement.lang='en'
  document.body.innerHTML=`<style>
    * { box-sizing:border-box }
    body { background:linear-gradient(120deg,#e6f5ff,#eef2fc 48%,#f6eefc); margin:0; color:#122842; font:17px/1.4 system-ui }
    main { padding:32px; width:max-content }
    h1 { font-size:30px; margin:0 0 6px; letter-spacing:-.6px }
    p { margin:0 0 22px }
    section { display:flex; gap:18px }
    h2 { font-size:19px; margin:0; padding:12px 14px }
    article { width:400px; border-radius:14px; background:white; overflow:hidden; box-shadow:0 3px 12px #10385515 }
    canvas { display:block; width:400px; margin-bottom:3px }
    footer { font-size:15px; padding:12px 14px; font-variant-numeric:tabular-nums }
    aside { font-size:15px; margin-top:18px; color:#445c7a }
  </style><main>
    <h1>Camera grain in ${amount>5?'dim':'indoor'} light</h1>
    <p>Same 720p input in every column. The lower row magnifies the dial and speaker grille four times.</p>
    <section></section>
    <aside>Simulated camera noise · ${api==='webgpu'?'WebGPU':'WebGL 2'} · Root mean square error against the clean drawing, on a 0 to 255 scale. Lower is better.</aside>
  </main>`
  const section=document.querySelector('section')
  const slots=[]
  for(const mode of modes) {
    const node=document.createElement('article')
    node.innerHTML='<h2></h2><canvas width="400" height="240"></canvas><canvas width="400" height="224"></canvas><footer></footer>'
    node.querySelector('h2').textContent=label(mode)
    section.appendChild(node)
    slots.push({mode,node,model:await renderer(mode,api),values:[]})
  }
  const read=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
  for (let n=0;n<count;n++) {
    const {reference,input}=draw(n,amount>5?'night':'day')
    if(amount<5) for(let p=0;p<input.data.length;p++){
      input.data[p]=reference.data[p]+(input.data[p]-reference.data[p])*amount/5.5
    }
    const original=frame(reference.data,n)
    const source=frame(input.data,n)
    const clean=await slots[0].model.render(original,.15,undefined,color)
    read.drawImage(clean,-400,-240)
    const ref=read.getImageData(0,0,width,height).data
    clean.close()
    for(const slot of slots){
      const bitmap=await slot.model.render(source,.15,undefined,color)
      const [a,b]=slot.node.querySelectorAll('canvas')
      a.getContext('2d').drawImage(bitmap,-400,-240)
      const ctx=b.getContext('2d')
      ctx.imageSmoothingEnabled=false
      ctx.drawImage(bitmap,400+223,240+77,100,56,0,0,400,224)
      read.drawImage(bitmap,-400,-240)
      const actual=read.getImageData(0,0,width,height).data
      let sum=0
      for(let i=0;i<ref.length;i++) sum+=(actual[i]-ref[i])**2
      slot.values.push(Math.sqrt(sum/(3*width*height)))
      bitmap.close()
    }
    source.close()
    original.close()
  }
  for(const slot of slots) {
    slot.model.close()
    const mean=slot.values.reduce((a,b)=>a+b,0)/count
    slot.node.querySelector('footer').textContent='Average error over '+count+' frames   ·   '+mean.toFixed(2)
  }
  return slots.map(({mode,values})=>({api,amount,mode,values}))
}
