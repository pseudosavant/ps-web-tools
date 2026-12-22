import {startCompositeWorker} from '../../longpipe-effects.js'
import {blurStrength} from '../../background-settings.js'
import {classify} from './score.js'

const round=x=>+x.toFixed(6)
function tally(){return {n:0,abs:0,sq:0,above:0,hist:new Uint32Array(256)}}
function count(t,error) {
  t.n++
  t.abs+=error
  t.sq+=error*error
  t.hist[error]++
  if(error>2)t.above++
}
function describe(t) {
  if(!t.n)return null
  const q=f=>{
    let n=0
    for(const [i,count] of t.hist.entries())if((n+=count)>=t.n*f)return i
  }
  return {n:t.n,mae:round(t.abs/t.n),rms:round(Math.sqrt(t.sq/t.n)),
    over2:round(100*t.above/t.n),p99:q(.99),p999:q(.999),max:q(1)}
}

// Compare final sRGB channels against the unmodified compositor with the
// same camera, network and correction. Opacity scores alone miss color errors.
// Edge is a band around the supplied matte. It is not a predicted region.
export function differences18(expected,actual,regions,w) {
  if(expected.length!==actual.length||expected.length!==regions.length*4)throw Error('Invalid picture length')
  const all=tally(),by=[tally(),tally(),tally(),tally()],seams=tally()
  for(let i=0,p=0;i<regions.length;i++,p+=4) {
    const x=i%w
    const seam=x>=510 && x<w-2 && (x%512<2 || x%512>509)
    if(expected[p+3]!==255||actual[p+3]!==255)throw Error('Transparent frame')
    for(let j=0;j<3;j++) {
      const d=Math.abs(expected[p+j]-actual[p+j])
      count(all,d)
      count(by[regions[i]],d)
      if(seam)count(seams,d)
    }
  }
  return {all:describe(all),edge:describe(by[1]),foreground:describe(by[2]),
    background:describe(by[3]),seams:describe(seams)}
}
async function decode(src) {
  const img=new Image()
  img.src=src
  await img.decode()
  return img
}
export async function measure({config}) {
  const {levels,sources,target:shape,replace}=config.measure18
  const [w,h]=shape?shape.split('x').map(Number):config.hd?[1920,1080]:[1280,720]
  const {w:wide,h:narrow}=config.fixedSize
  const worker=await startCompositeWorker({backend:config.backend,mode:replace?'replace':'blur',learned:true,
    width:w>h?wide:narrow,height:w>h?narrow:wide,signal:new AbortController().signal,benchmark:true})
  const size={width:w,height:h}
  const context=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true,alpha:true})
  const pixels=frame=>{
    context.globalCompositeOperation="copy"
    context.drawImage(frame,0,0,w,h)
    return context.getImageData(0,0,w,h).data
  }
  const results=[]
  try {
    for(const item of sources) {
      const [source,mask]=await Promise.all([decode(item.image),decode(item.mask)])
      if(source.width!==1920||source.height!==1080||source.width!==mask.width||source.height!==mask.height)throw Error('Expected full camera frames')
      const canvas=new OffscreenCanvas(shape?w:1920,shape?h:1080)
      const paint=canvas.getContext('2d',{alpha:false})
      const cut=image=>{
        // Preserve proportions and use the same center crop for labels and colors.
        const width=1080*w/h
        paint.drawImage(image,(1920-width)/2,0,width,1080,0,0,w,h)
        return canvas
      }
      const regions=classify(pixels(shape?cut(mask):mask),w,h,Math.round(Math.min(w,h)/60))
      if(shape)cut(source)
      else paint.drawImage(source,0,0)
      const yuv=item.yuv && await (await fetch(item.yuv)).arrayBuffer()
      if(yuv && yuv.byteLength!==1920*1080*3/2)throw Error('Bad input plane lengths')
      for(const level of levels) {
        const target=item.targets && await decode(item.targets[level])
        const frame=yuv ? new VideoFrame(yuv,{timestamp:0,format:'I420',codedWidth:1920,codedHeight:1080,
          colorSpace:{matrix:'smpte170m',primaries:'bt709',transfer:'bt709',fullRange:false}}) :
          new VideoFrame(canvas,{timestamp:0})
        let output
        globalThis.expected18=undefined
        try {
          output=await worker.render(frame,blurStrength[level],30000,true,size)
          const ref=target??globalThis.expected18
          if(ref?.width!==w || ref.height!==h || output.width!==w || output.height!==h)throw Error('Inconsistent paired replay')
          const expected=pixels(ref)
          let lo=255,hi=0
          for(let i=0;i<expected.length;i+=4){lo=Math.min(lo,expected[i]);hi=Math.max(hi,expected[i])}
          if(hi-lo<12)throw Error('Flat reference frame')
          results.push({id:item.id,level,...differences18(expected,pixels(output),regions,w)})
        } finally {
          frame.close()
          output?.close()
          globalThis.expected18?.close()
        }
      }
    }
    return {size,reference:config.measure18.optics?"label":"matched",results}
  } finally { worker.close() }
}
