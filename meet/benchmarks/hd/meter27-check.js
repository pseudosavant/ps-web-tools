// Force a bitmap first as in createBackgroundEffect, then direct frames,
// an import rejection and a resize. Count explicitly created full textures.
// Run in an isolated page. No camera permissions or live camera are used.
export async function lifecycle(height) {
  const { createGpuEffect } = await import('./next/longpipe-webgpu.js')
  const width = height * 16 / 9
  const meter = {due:()=>true, accept() {}}
  const effect = await createGpuEffect({ mode:'off', width:448, height:256, meter })
  const frame = new VideoFrame(new Uint8Array(width*height*1.5).fill(128), {
    format:'I420', timestamp:0, codedWidth:width, codedHeight:height
  })
  const bitmap = await createImageBitmap(frame)
  const small = new OffscreenCanvas(960,540)
  small.getContext('2d').drawImage(bitmap, 0, 0, 960, 540)
  const proto = GPUDevice.prototype
  const allocate = proto.createTexture, video = proto.importExternalTexture
  const destroy = GPUTexture.prototype.destroy
  const live = new Set()
  let total = 0
  proto.createTexture = function(info) {
    const texture = allocate.call(this,info)
    if (texture.width >= 540) {
      live.add(texture)
      total++
    }
    return texture
  }
  GPUTexture.prototype.destroy = function() {
    live.delete(this)
    return destroy.call(this)
  }
  const sizes=[]
  const inspect=async input=>{
    const out=await effect.render(input,.15,undefined,new Float32Array([1,1,1,0]))
    const w=input.displayWidth??input.width
    if(out.width!==w||out.height!==w*9/16)throw Error('Surface dimensions changed')
    {
      const ctx=new OffscreenCanvas(1,1).getContext('2d',{willReadFrequently:true})
      ctx.drawImage(out,0,0,1,1)
      const color=ctx.getImageData(0,0,1,1).data
      if(color[3]!==255||color.subarray(0,3).some(v=>Math.abs(v-130)>4))throw Error('Incorrect fallback color')
    }
    out.close()
    await effect.sync()
    await new Promise(resolve=>setTimeout(resolve,16))
    sizes.push([total, live.size])
  }
  try {
    await inspect(bitmap)
    await inspect(frame)
    await inspect(frame)
    proto.importExternalTexture = () => { throw Error('Simulated unavailable external image') }
    await inspect(frame)
    await inspect(frame)
    await inspect(small)
    if(JSON.stringify(sizes)!=='[[1,1],[1,0],[1,0],[2,1],[2,1],[3,1]]')
      throw Error('Unexpected allocation count '+JSON.stringify(sizes))
    return sizes
  } finally {
    proto.createTexture=allocate
    GPUTexture.prototype.destroy=destroy
    proto.importExternalTexture=video
    bitmap.close()
    frame.close()
    effect.close()
  }
}
