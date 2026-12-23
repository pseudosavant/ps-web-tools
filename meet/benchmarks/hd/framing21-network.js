// YuNet-specific, single-threaded CPU prototype. Pack the model in a
// private lab before use. This module never loads a video or requests media.
export const layers = [
  [2,16,16],[6,16,16],[9,16,32],[12,32,32],[15,32,64],
  ...[19,22,26,29,33,36,39,44,49].map(n=>[n,64,64]),
  ...[52,54,56].map(n=>[n,64,8])
]

function parameters(bits) {
  const blocks = {}
  let bytes = 16*(1+3*3*3)*4
  for (const [name,inputs,outputs] of layers) {
    const kernel = bytes
    const integer=bits!==32 && outputs!==8
    bytes += outputs*(integer?8+inputs*bits/8:4+inputs*4)
    blocks[name] = { kernel, depth:bytes, input:inputs*4, output:outputs*4 }
    bytes += (9+1)*outputs*4
  }
  return { blocks, bytes }
}
export const weightBytes=(bits=32)=>parameters(bits).bytes

function collect(values,w,h,width,height,step,proposals,threshold) {
  const minLogit = Math.log(threshold*threshold/(1-threshold*threshold))
  for(let index=0;index<w*h;index++) {
    const p=index*8
    const cls=values[p], obj=values[p+1]
    if (cls<minLogit || obj<minLogit) continue
    const score=1/Math.sqrt((1+Math.exp(-cls))*(1+Math.exp(-obj)))
    if (!(score>=threshold)) continue
    const x=index%w, y=Math.floor(index/w)
    const cx=x+values[p+2], cy=y+values[p+3]
    const dx=Math.exp(values[p+4])*.5, dy=Math.exp(values[p+5])*.5
    const pupil=x+(values[p+6]+values[p+7])*.5
    proposals.push({ score, l:(cx-dx)*step/width, r:(cx+dx)*step/width,
      t:(cy-dy)*step/height, b:(cy+dy)*step/height, x:pupil*step/width })
  }
}

function overlap(a,b) {
  const common=Math.max(0,Math.min(a.r,b.r)-Math.max(a.l,b.l))*
    Math.max(0,Math.min(a.b,b.b)-Math.max(a.t,b.t))
  return common/((a.r-a.l)*(a.b-a.t)+(b.r-b.l)*(b.b-b.t)-common)
}

export async function detector(binary, weights, inspect) {
  const {instance}=await WebAssembly.instantiate(binary)
  const {memory,stem,mix,mixPair,predict,depth,depthStripe,stripe,logits,pool,pooled,expand,quantize,bits}=instance.exports
  const {blocks,bytes}=parameters(bits?.value??32)
  if (weights.byteLength!==bytes) throw Error('Incorrect model size')
  const raw=ArrayBuffer.isView(weights)?new Uint8Array(weights.buffer,weights.byteOffset,weights.byteLength):
    new Uint8Array(weights)
  new Uint8Array(memory.buffer).set(raw)
  const a=(bytes+63)&~63
  const measure={ bytes:memory.buffer.byteLength }
  let dirty=a
  function detect(data,width,height,threshold=.75) {
    if (!Number.isInteger(width) || width%32 || width<64 || width>448 ||
        !Number.isInteger(height) || height<32 || height>width ||
        data.length!==width*height*4 || !(threshold>=.3&&threshold<1)) {
      throw Error('Unexpected detector input')
    }
    const padded=(height+31)&~31
    const pixels=width*padded
    // Workspace A holds dense features. Shrink in place, then reserve its
    // unused tail for the two skip connections and the eight prediction maps.
    const b=a+pixels*16, skip8=a+pixels*8, skip16=a+pixels*12, output=a+pixels*14
    const needed=b+(width/4+2)*(padded/4+2)*64*4
    if (needed>memory.buffer.byteLength) {
      memory.grow(Math.ceil((needed-memory.buffer.byteLength)/65536))
      measure.bytes=memory.buffer.byteLength
    }
    dirty=Math.max(dirty,needed)
    const stride=(width+2)*4
    const image=new Uint8Array(memory.buffer,b,(padded+2)*stride)
    // Workspace B also holds the camera bytes. Erase the one-pixel border
    // and the bottom pad even when the previous call used another scale.
    image.fill(0,0,stride+4)
    for(let y=0; y<height; y++) {
      const row=(1+y)*stride+4
      image.set(data.subarray(y*width*4,(y+1)*width*4),row)
      image.fill(0,row+width*4,row+width*4+8)
    }
    image.fill(0,(height+1)*stride)

    const proposals=[]
    function layer(key,step,src=a,dst=a) {
      const {kernel, depth:dw, input, output:channels}=blocks[key]
      const w=width/step,h=padded/step
      if (channels===32) {
        predict(src,b,w,h,input,channels,kernel)
        logits(b,output,w,h,channels,dw)
        collect(new Float32Array(memory.buffer,output,w*h*8),w,h,width,height,step,proposals,threshold)
      } else {
        inspect?.(key,new Float32Array(memory.buffer,src,w*h*input/4))
        const point=mixPair && w%2===0 ? mixPair : mix
        const shrink=key===2 || key===15
        const dw3=pooled && shrink ? pooled : depthStripe && w%stripe.value===0 ? depthStripe : depth
        // The dense input to a 1 × 1 mix has no more readers at this point.
        if (quantize) quantize(src,w*h*input)
        point(src,b,w,h,quantize?input/2:input,channels,kernel)
        dw3(b,dst,w,h,channels,dw)
        if (shrink && !pooled) pool(dst,dst,w/2,h/2,channels)
      }
    }
    stem(b,a,width/2,padded/2,0)
    layer(2,2)
    for(const key of [6,9,12,15]) layer(key,4)
    layer(19,8)
    layer(22,8,a,skip8)
    pool(skip8,a,width/16,padded/16,256)
    layer(26,16)
    layer(29,16,a,skip16)
    pool(skip16,a,width/32,padded/32,256)
    for(const key of [33,36,39]) layer(key,32)
    layer(56,32)
    expand(a,skip16,width/16,padded/16)
    layer(44,16,skip16)
    layer(54,16)
    expand(a,skip8,width/8,padded/8)
    layer(49,8,skip8)
    layer(52,8)

    const faces=[]
    for(const f of proposals.sort((a,b)=>b.score-a.score)) {
      if (!faces.some(other=>overlap(f,other)>.3)) faces.push(f)
      if (faces.length>=2) break
    }
    return faces
  }
  function clear() {
    new Uint8Array(memory.buffer,a,dirty-a).fill(0)
    dirty=a
  }
  return { detect, clear, measure }
}
