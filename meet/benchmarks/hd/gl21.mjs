// WebGL 2 only. Keep the mask pass and coefficients intact while cutting
// unused render channels or reusing bound intermediate feature textures.
import {change} from './profile18.mjs'

function narrow21(gpu, detail, pair) {
  const {gl}=gpu
  if(gpu.dtype!=='f16' || !gl.getExtension('EXT_color_buffer_float'))throw Error('Needs float render targets')
  const target=Object.create(gpu)
  target.textureFormat={...gpu.textureFormat,internalFormat:pair?gl.RG16F:gl.R16F,format:pair?gl.RG:gl.RED}
  return target.tensor(detail.h,detail.w,4)
}

// Count readers using the exact bindings in the pinned graph. Recycle only
// single-use hidden layers with an adjacent consumer. Skip all residuals,
// the last output, custom operations, weights and orientation-specific state.
function reuse21(gl,steps,mode){
  const slots=new Map()
  const readers=new Map()
  for(const {op} of steps)for(const {texture} of op.samplers??[]){
    readers.set(texture,1+(readers.get(texture)||0))
  }
  for(const [i,{op,name,args}] of steps.entries()){
    const depth=name==='DepthwiseConv2d'
    const expand=name==='Conv2d' && args[2].kernel===1 && args[2].activation==='relu6'
    if(!depth && !expand || (mode==='dw' && !depth) || (mode==='exp' && !expand))continue
    const next=steps[i+1]?.op
    const t=op.output
    if(!t?.texture || !t.texW || !t.texH || !op.samplers || !next?.samplers || op.glCache || next.glCache)continue
    if(readers.get(t.texture)!==1)continue
    const read=next.samplers.find(s=>s.texture===t.texture)
    if(!read||steps[i+1].args[0]!==t)continue
    const key=`${name}:${t.texW}x${t.texH}`
    const prev=slots.get(key)
    if(!prev){slots.set(key,t.texture);continue}
    if(op.samplers.some(s=>s.texture===prev)||next.output.texture===prev)throw Error('Overlapping GL bindings')
    const old=t.texture
    t.texture=prev
    read.texture=prev
    gl.deleteTexture(old)
  }
}

export function gl21(s,option){
  if(['mono','duo'].includes(option)){
    return narrow21.toString()+'\n'+change(s,'const output = gpu.tensor(detail.h, detail.w, 4)',
      option==='duo'?'const output = narrow21(gpu,detail,shader===middle)':
      'const output = shader===middle?gpu.tensor(detail.h,detail.w,4):narrow21(gpu,detail,false)')
  }
  const start='  const backend = Object.create(gpu)'
  s=change(s,start,`  const trace21=[]
  for(const name of Object.keys(ops)) {
    const make=ops[name]
    ops[name]=(...args)=>{
      const op=make(...args)
      trace21.push({op,args,name})
      return op
    }
  }
${start}`)
  s=change(s,'  if (extension) model.optimize =',`  reuse21(gl,trace21,'${option}')
  if (extension) model.optimize =`)
  return reuse21.toString()+'\n'+s
}

export async function prepareGL21(lib,renderer,settings,history,warm) {
  const {width,height}=settings
  let alpha,stats,restore
  class TierModel extends lib.TierModel {
    constructor(gpu,...args) {
      const {gl}=gpu
      let current
      const sizes=new Map()
      const bound=gl.bindTexture.bind(gl),define=gl.texImage2D.bind(gl),drop=gl.deleteTexture.bind(gl)
      gl.bindTexture=(key,value)=>{current=value;return bound(key,value)}
      gl.texImage2D=(...a)=>{
        const bytes=new Map([[gl.RGBA16F,8],[gl.R16F,2],[gl.RG16F,4],[gl.RGBA32F,16]]).get(a[2])
        if(!bytes||!current||a.length!==9)throw Error('Unaccounted GL allocation '+a[2])
        sizes.set(current,a[3]*a[4]*bytes)
        return define(...a)
      }
      gl.deleteTexture=t=>{sizes.delete(t);return drop(t)}
      super(gpu,...args)
      gl.bindTexture=bound
      gl.texImage2D=define
      restore=()=>{gl.deleteTexture=drop}
      stats=()=>{
        for(const t of sizes.keys())if(!gl.isTexture(t))sizes.delete(t)
        return {count:sizes.size,bytes:[...sizes.values()].reduce((a,b)=>a+b,0)}
      }
      alpha=()=>{
        const fbo=gl.createFramebuffer()
        gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.output.texture,0)
        const values=new Float32Array(4*width*height)
        gl.readPixels(0,0,width,height,gl.RGBA,gl.FLOAT,values)
        gl.bindFramebuffer(gl.FRAMEBUFFER,null)
        gl.deleteFramebuffer(fbo)
        if(gl.getError()!==gl.NO_ERROR)throw Error('GL readback failed')
        return values
      }
    }
  }
  const effect=renderer.createGpuEffect({...settings,createTemporalMatte:history,lib:{...lib,TierModel}})
  restore()
  if(warm)for(let i=0;i<10000 && effect.optimize?.();i++)await new Promise(resolve=>setTimeout(resolve,2))
  return {effect,alpha,stats:stats()}
}
