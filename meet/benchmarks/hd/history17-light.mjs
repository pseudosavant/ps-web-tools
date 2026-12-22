// One-channel arithmetic check. This isolates the response to different
// color and coverage storage choices without a video or graphics device.
const decode=v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4
const encode=v=>v<=.0031308?12.92*v:1.055*Math.max(0,v)**(1/2.4)-.055
const byte=v=>Math.min(255,Math.max(0,Math.round(255*v)))
const alphaFloor=.0001

function store(mode,value,weight) {
  if (mode==='exact') return [value,weight]
  let q=byte(weight)/255
  if (mode==='linear') return [byte(value)/255,q]
  if (mode==='compensated' && weight>0) {
    q=Math.max(q,1/255)
    value*=q/Math.max(weight,alphaFloor)
  }
  return [decode(byte(encode(value))/255),q]
}

function blur(mode,foreground,a,other,b) {
  const w=(1-a)**2
  const v=(1-b)**2
  const first=store(mode,foreground*w,w)
  const second=store(mode,other*v,v)
  // A repeating two-color checkerboard and a symmetric 1/4, 1/2, 1/4
  // horizontal filter give identical samples for the vertical pass.
  const horizontal=store(mode,(first[0]+second[0])/2,(first[1]+second[1])/2)
  const [color,coverage]=store(mode,...horizontal)
  return byte(encode(a*foreground+(1-a)*color/Math.max(coverage,alphaFloor)))
}

export function error17(mode,checker=false) {
  if (!['linear','srgb','compensated'].includes(mode)) throw Error('Unknown storage')
  let sum=0,worst=0,large=0
  for (let color=0;color<256;color++) {
    const source=decode(color/255)
    const neighbor=checker?decode(1-color/255):source
    for (let i=0;i<256;i++) {
      const a=i/255
      const b=checker?Math.min(1,a+.04):a
      const delta=Math.abs(blur(mode,source,a,neighbor,b)-blur('exact',source,a,neighbor,b))
      sum+=delta
      worst=Math.max(worst,delta)
      if (delta>4) large++
    }
  }
  return {mean:sum/65536,worst,large}
}
