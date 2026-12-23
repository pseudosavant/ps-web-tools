// Experimental input path for unrotated, integer-scale 4:2:0 frames.
// Read native planes once. Convert just the pixels needed by the detector.
// The camera stream and what the viewer sees are never modified.
function rgb({matrix,fullRange}) {
  const hd=matrix==='bt709'
  const red=hd?.2126:.299,blue=hd?.0722:.114
  const green=1-red-blue
  const yScale=fullRange?1:255/219
  const cScale=fullRange?1:255/224
  const rv=2*(1-red)*cScale,bu=2*(1-blue)*cScale
  return {zero:fullRange?0:16,yScale,rv,bu,gu:-blue*bu/green,gv:-red*rv/green}
}

function supported(frame) {
  const {format,displayWidth:w,displayHeight:h,visibleRect:rect,colorSpace:color}=frame
  const step=w/320
  return ['I420','NV12'].includes(format) && !frame.rotation && !frame.flip &&
    rect?.width===w && rect.height===h && w>=320 && h<=w && Number.isInteger(step) &&
    Number.isInteger(h/(step*2)) && ['bt709','bt470bg','smpte170m'].includes(color?.matrix) &&
    typeof color.fullRange==='boolean'
}

export function nativeReader() {
  let raw,rgba,used=0
  function clear() {
    raw?.fill(0)
    rgba?.fill(0,0,used)
    used=0
  }
  return async frame=>{
    if (!supported(frame)) return null
    const length=frame.allocationSize()
    if (length>6*1024*1024) return null
    if (raw?.length!==length) raw=new Uint8Array(length)
    let layout
    try { layout=await frame.copyTo(raw) }
    catch (error) {
      clear()
      if (error.name==='NotSupportedError') return null
      throw error
    }
    const [luma,u,v]=layout
    const interleaved=frame.format==='NV12'
    const {zero,yScale,rv,bu,gu,gv}=rgb(frame.colorSpace)
    function sample(w,h) {
      const step=frame.displayWidth/w
      if (![160,320].includes(w) || h*step!==frame.displayHeight) throw Error('Incorrect plane size')
      const left=(step-1)>>1,add=step%2===0?1:0
      const extent=w*h*4
      const capacity=w===160?extent*4:extent
      if (!rgba || rgba.length<capacity) rgba=new Uint8ClampedArray(capacity)
      used=Math.max(used,extent)
      let i=0
      for(let y=0;y<h;y++) {
        const row=left+y*step
        const lum=luma.offset+luma.stride*row
        const a=u.offset+u.stride*(row>>1)
        const b=interleaved?a+1:v.offset+v.stride*(row>>1)
        const down=add*luma.stride
        for(let x=0;x<w;x++) {
          const col=left+x*step
          const base=lum+col
          // An even scale puts the sample halfway between four pixels.
          const value=(raw[base]+raw[base+add]+raw[base+down]+raw[base+down+add])*.25
          const Y=(value-zero)*yScale
          const chroma=interleaved?col&~1:col>>1
          const U=raw[a+chroma]-128,V=raw[b+chroma]-128
          rgba[i++]=Y+rv*V
          rgba[i++]=Y+gu*U+gv*V
          rgba[i++]=Y+bu*U
          rgba[i++]=255
        }
      }
      return rgba.subarray(0,extent)
    }
    return {sample,clear}
  }
}
