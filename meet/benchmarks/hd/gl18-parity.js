// Used only by the in-memory RGB worker. Compare the floating point red
// channel of the network output before history or upsampling.
export async function warm18(reference,candidate,w,h) {
  const limit=performance.now()+20000
  for(const effect of [reference,candidate]) {
    if(!effect.optimize && Math.max(w,h)<640)continue
    if(!effect.optimize)throw Error('WebGL specialization unavailable')
    while(effect.optimize()) {
      if(performance.now()>limit)throw Error('WebGL parity specialization timeout')
      await new Promise(resolve=>setTimeout(resolve,2))
    }
  }
}

export function alpha18(expected,actual,w,h,specialized=Math.max(w,h)>=640,referenceSpecialized=specialized) {
  const n=w*h
  if(expected.length!==4*n || actual.length!==4*n || !n)throw Error('Wrong network dimensions')
  let changed=0,overByte=0,flips=0,total=0,squared=0,max=0,worst=null,lo=1,hi=0
  for(let i=0;i<n;i++) {
    const a=expected[i*4],b=actual[i*4]
    if(!(a>=0 && a<=1 && b>=0 && b<=1))throw Error('Invalid network opacity')
    lo=Math.min(lo,a)
    hi=Math.max(hi,a)
    const d=Math.abs(a-b)
    if(!d)continue
    changed++
    if(d>1/255)overByte++
    if((a>=.5)!==(b>=.5))flips++
    if(d>max){max=d;worst=[i%w,Math.floor(i/w)]}
    total+=d
    squared+=d*d
  }
  return {w,h,n,specialized,referenceSpecialized,lo,hi,changed,overByte,flips,
    mae:total/n,rms:Math.sqrt(squared/n),max,worst}
}
