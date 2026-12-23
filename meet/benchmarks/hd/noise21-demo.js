// The room and the grain are generated locally. No camera code or model load.
import { profile21 } from './noise21-filter.js'

const W=400,H=240
const el=id=>document.getElementById(id)
const scene=()=>new OffscreenCanvas(W,H).getContext('2d',{alpha:false,willReadFrequently:true})

function stillLife() {
  const ctx=scene()
  function rect(x,y,w,h,color,r=0) {
    ctx.fillStyle=color
    ctx.beginPath()
    ctx.roundRect(x,y,w,h,r)
    ctx.fill()
  }
  function disk(x,y,r,fill) {
    ctx.beginPath()
    ctx.arc(x,y,r,0,2*Math.PI)
    ctx.fillStyle=fill
    ctx.fill()
  }
  function line(ax,ay,bx,by,color,width=1) {
    ctx.strokeStyle=color
    ctx.lineWidth=width
    ctx.beginPath()
    ctx.moveTo(ax,ay)
    ctx.lineTo(bx,by)
    ctx.stroke()
  }
  function gradient(x,y,w,h,...colors) {
    const g=ctx.createLinearGradient(x,y,x+w,y+h)
    colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c))
    return g
  }
  // A slant of afternoon light on the wall and a wooden shelf.
  rect(0,0,W,H,gradient(0,0,300,160,'#749a9c','#476976','#284757'))
  ctx.save()
  ctx.transform(1,0,-.47,1,0,0)
  rect(-30,0,256,H,'#f4e8b528')
  rect(242,0,66,H,'#f4e8b516')
  ctx.restore()
  rect(0,177,W,H-177,gradient(0,177,0,H-177,'#bf7448','#e6a86d','#bc7749'))
  for(let i=0;i<20;i++) {
    const x=(73*i)%W
    line(x,180+(i*17)%62,x+32+(i*37)%109,180+(i*17)%62,'#733a2526')
  }
  const shade=ctx.createRadialGradient(0,0,.05,0,0,1)
  shade.addColorStop(0,'#271624da')
  shade.addColorStop(1,'#291a2400')
  function shadow(x,y,w,h) {
    ctx.save()
    ctx.translate(x,y)
    ctx.scale(w,h)
    rect(-1,-1,2,2,shade)
    ctx.restore()
  }
  shadow(255,196,201,18)
  shadow(62,200,72,19)
  // Layered leaves with tilted stems.
  const leaves=[
    [74,63,32,21],[56,86,5,65],[64,103,91,35],
    [37,111,-4,94],[68,123,109,83],[36,136,9,121],[61,75,104,9]
  ]
  for(const [i,[x,y,u,v]] of leaves.entries()) {
    line(53,157,x,y,'#324936',2)
    ctx.save()
    ctx.translate(x,y)
    ctx.rotate(Math.atan2(v-y,u-x))
    const length=Math.hypot(u-x,v-y)
    ctx.fillStyle=i%2?'#326b58':'#78a35f'
    ctx.beginPath()
    ctx.moveTo(0,0)
    ctx.bezierCurveTo(5,-23,length-8,-9,length,0)
    ctx.bezierCurveTo(length-17,6,16,22,0,0)
    ctx.fill()
    line(1,0,length-6,0,i%2?'#7fa076':'#aac47d',1.1)
    ctx.restore()
  }
  rect(16,146,74,51,gradient(16,146,74,4,'#d67850','#fdaf68','#984831'),15)
  rect(12,140,82,13,gradient(12,140,82,0,'#f5935f','#ffc17e','#b55537'),4)
  for(let i=0;i<5;i++)line(20,157+7*i,84,157+7*i,'#ffd39893')
  // Teal portable radio, with a nickel trim and an inset speaker.
  line(132,58,215,12,'#182d38',4)
  line(131,57,214,11,'#e5e6d8',2)
  disk(216,11,3.3,'#d9cfb3')
  rect(140,180,27,20,'#2f2e33',4)
  rect(327,180,27,20,'#2f2e33',4)
  rect(167,34,157,35,'#18373c',10)
  rect(175,43,141,18,'#3f626c',3)
  rect(183,34,112,11,'#744637',4)
  for(let i=0;i<6;i++)rect(192+16*i,51,14,13,i===2?'#ed714c':'#e9dac6',2)
  rect(109,58,276,134,'#0e353a',19)
  rect(109,56,271,133,gradient(110,57,260,135,'#53c0b3','#208a88','#1b696e'),18)
  rect(114,61,261,123,'#c0cdaf',14)
  rect(116,63,257,119,'#19565c',13)
  rect(118,65,253,115,gradient(116,65,0,115,'#309993','#1a746f'),12)
  rect(128,76,117,93,'#efe3c4',10)
  rect(130,78,113,89,'#74604d',8)
  rect(131,79,111,87,gradient(131,78,110,88,'#e8c99c','#9a7345'),7)
  for(let y=83;y<164;y+=3)for(let x=135+(y%2);x<240;x+=4) {
    rect(x,y,2,1.5,'#4c413b')
  }
  rect(184,114,56,16,'#c09864',3)
  rect(185,115,54,14,'#183c3e',2)
  ctx.fillStyle='#f2d39b'
  ctx.font='italic 700 10px Georgia'
  ctx.fillText('Sonata',195,125)
  rect(255,76,105,42,'#ebcd98',6)
  rect(257,78,101,38,gradient(258,78,22,38,'#193240','#204851','#121d2e'),4)
  for(let i=0;i<=29;i++){
    const x=264.5+3*i
    const major=i%5===0
    line(x,97,x,major?87:92,'#e8d6a7')
    line(x,102,x,major?110:106,'#86bba6')
    if(major){
      ctx.font='6px system-ui'
      ctx.fillStyle='#e7d0aa'
      ctx.fillText(String(88+.6*i),x-4,86)
    }
  }
  line(263,99.5,352,99.5,'#e7b65c',1.5)
  for(const x of [281,334]){
    disk(x+2,151,21,'#1a5557')
    disk(x,148,20,'#0e3b3d')
    disk(x,148,18,gradient(x-12,134,22,27,'#f7f4d1','#977659','#ddd4b9'))
    disk(x,148,14,gradient(x-12,134,26,24,'#d3b483','#f5daac'))
    disk(x,148,11,'#eed1a7')
    for(let i=-11;i<=11;i++){
      line(x+Math.sin(i*.22)*20,148-Math.cos(i*.22)*20,
        x+Math.sin(i*.22)*22,148-Math.cos(i*.22)*22,'#e7d1a7a6')
    }
  }
  line(273,136,278,144,'#362932',2)
  return ctx.canvas
}

function drawing() {
  const art=stillLife()
  const ctx=scene()
  const noise=ctx.createImageData(W,H)
  const chroma=new Float32Array(W*H*3/4)
  return (frame,kind)=>{
    const angle=1.4*Math.sin(frame/21)
    ctx.drawImage(art,0,0)
    ctx.fillStyle='#ff6445'
    ctx.fillRect(306+angle*30,79,2,36)
    ctx.strokeStyle='#3e3033'
    ctx.lineWidth=2
    ctx.beginPath()
    ctx.moveTo(334+Math.sin(angle)*4,148-Math.cos(angle)*4)
    ctx.lineTo(334+Math.sin(angle)*14,148-Math.cos(angle)*14)
    ctx.stroke()
    const target=ctx.getImageData(0,0,W,H)
    if(kind==='clean')return {input:target,reference:ctx.getImageData(0,0,W,H)}
    let seed=2150+frame
    const random=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)-.5
    const bell=()=>2*(random()+random()+random())
    const dark=kind==='night'
    for(let i=0;i<chroma.length;i++)chroma[i]=bell()*(dark?8:5.5)
    for(let y=0;y<H;y++)for(let x=0;x<W;x++) {
      const k=(x+y*W)*4
      const b=((x>>1)+(y>>1)*(W/2))*3
      const grain=bell()*(dark?9:5.5)
      for(let c=0;c<3;c++){
        if(dark)target.data[k+c]=target.data[k+c]*.48+6
        noise.data[k+c]=target.data[k+c]+chroma[b+c]+grain
      }
      noise.data[k+3]=255
    }
    return {input:noise,reference:target}
  }
}

// Draw the real fragment and vertex shader over a fully opaque foreground.
// The repeated tile gives the detector a complete HD input. A 640 x 384
// guide duplicates the matte's current colors, with 8-bit demo storage.
function filter() {
  const gl=new OffscreenCanvas(W,H).getContext('webgl2',{alpha:false,antialias:false})
  if(!gl)throw Error('WebGL 2 is unavailable')
  const source=new OffscreenCanvas(1280,720).getContext('2d',{alpha:false})
  const tile=scene()
  const programs=new Map()
  function compile(vert,frag) {
    const program=gl.createProgram()
    for(const [stage,text] of [[gl.VERTEX_SHADER,vert],[gl.FRAGMENT_SHADER,frag]]) {
      const shader=gl.createShader(stage)
      gl.shaderSource(shader,'#version 300 es\nprecision highp float;\n'+text)
      gl.compileShader(shader)
      gl.attachShader(program,shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('Could not compile shader')
    gl.useProgram(program)
    gl.uniform1i(gl.getUniformLocation(program,'source'),0)
    gl.uniform1i(gl.getUniformLocation(program,'matte'),1)
    return program
  }
  function texture(unit,w,h) {
    const target=gl.createTexture()
    gl.activeTexture(gl.TEXTURE0+unit)
    gl.bindTexture(gl.TEXTURE_2D,target)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,w,h)
    for(const param of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]){
      gl.texParameteri(gl.TEXTURE_2D,param,gl.LINEAR)
    }
    for(const param of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T]){
      gl.texParameteri(gl.TEXTURE_2D,param,gl.CLAMP_TO_EDGE)
    }
    return target
  }
  const downsample=compile(`
    out vec2 uv;
    void main() {
      uv = vec2(gl_VertexID == 1 ? 2. : 0.,gl_VertexID == 2 ? 2. : 0.);
      gl_Position = vec4(2.*uv-1.,0.,1.);
    }`,`
    in vec2 uv;
    uniform highp sampler2D source;
    out vec4 result;
    void main() {
      vec2 d = .25/vec2(640.,384.);
      vec2 e = vec2(d.x,-d.y);
      result = vec4(1.,.25*(texture(source,uv-d).rgb+texture(source,uv+d).rgb+
         texture(source,uv-e).rgb+texture(source,uv+e).rgb));
    }`)
  texture(0,1280,720)
  const target=texture(1,640,384)
  const buffer=gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER,buffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target,0)
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Framebuffer unavailable')
  gl.activeTexture(gl.TEXTURE0)
  return (image,profile)=>{
    if(!programs.has(profile)) {
      const {vertex,fragment,before,call}=profile21('webgl',profile,96)
      programs.set(profile,compile(vertex,`
        in vec2 uv;
        uniform highp sampler2D source,matte;
        out vec4 result;
        ${fragment}
        void main() {
          vec2 p = (vec2(400.,240.)*vec2(uv.x,1.-uv.y)+vec2(400.,240.))/vec2(1280.,720.);
          vec3 rgb = textureLod(source,p,0.).rgb;
          ${before}
          result = vec4(${call},1.);
        }`))
    }
    tile.putImageData(image,0,0)
    source.fillStyle=source.createPattern(tile.canvas,'repeat')
    source.fillRect(0,0,1280,720)
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,source.canvas)
    if(profile==='derivative'){
      gl.bindFramebuffer(gl.FRAMEBUFFER,buffer)
      gl.useProgram(downsample)
      gl.viewport(0,0,640,384)
      gl.drawArrays(gl.TRIANGLES,0,3)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null)
    gl.useProgram(programs.get(profile))
    gl.viewport(0,0,W,H)
    gl.drawArrays(gl.TRIANGLES,0,3)
    if(gl.isContextLost() || gl.getError()!==gl.NO_ERROR)throw Error('Rendering failed')
    return gl.canvas
  }
}

function inspect(frame,reference,highlight) {
  let sum=0
  for(let i=0;i<frame.data.length;i+=4){
    for(let c=0;c<3;c++){
      const d=frame.data[i+c]-reference.data[i+c]
      sum+=d*d
      if(highlight)frame.data[i+c]=Math.abs(d)*8
    }
  }
  return Math.sqrt(sum/(W*H*3))
}

function demo() {
  const original=el('original').getContext('2d',{alpha:false})
  const filtered=el('filtered').getContext('2d',{alpha:false,willReadFrequently:true})
  const controls=document.querySelectorAll('button,select,input')
  const play=el('play'),light=el('light'),mode=el('filter'),error=el('residual')
  const draw=drawing()
  let frame=0,timer,started=0,apply
  function pause(){
    clearInterval(timer)
    timer=undefined
    play.textContent='Play'
  }
  function show(score=true){
    try {
      apply??=filter()
      const {input,reference}=draw(frame,light.value)
      original.putImageData(input,0,0)
      filtered.drawImage(apply(input,mode.value),0,0)
      if(score || error.checked) {
        const result=filtered.getImageData(0,0,W,H)
        const before=inspect(input,reference,error.checked)
        const after=inspect(result,reference,error.checked)
        if(error.checked){
          original.putImageData(input,0,0)
          filtered.putImageData(result,0,0)
        }
        if(score) {
          const label=timer?'Starting frame':'This frame'
          const gain=before===0?'No added grain.':Math.round(100*(1-after/before))+'% less color error.'
          el('status').textContent=label+' · '+gain+' '+before.toFixed(2)+' before, '+after.toFixed(2)+' after.'
          el('hint').textContent=error.checked
            ?'Brighter pixels show larger errors. Each difference is magnified eight times.'
            :'Try dim light, then pause to inspect the fine lines.'
        }
      }
    } catch {
      pause()
      for(const c of controls)c.disabled=true
      el('status').textContent='WebGL 2 could not render the test. Try another browser with graphics acceleration.'
    }
  }
  function start() {
    pause()
    started=performance.now()
    play.textContent='Pause'
    timer=setInterval(()=>{
      frame++
      if(document.hidden || performance.now()-started>=20000)pause()
      show(!timer)
    },1000/15)
    show()
  }
  for(const c of controls)c.disabled=false
  for(const c of [light,mode,error])c.addEventListener('change',()=>show())
  play.addEventListener('click',()=>{
    if(!timer)start()
    else {pause();show()}
  })
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden && timer) {pause();show()}
  })
  window.addEventListener('pagehide',pause)
  if(document.hidden || matchMedia('(prefers-reduced-motion:reduce)').matches)show()
  else start()
}
demo()
