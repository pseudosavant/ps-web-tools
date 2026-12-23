// Compare detector input layout changes without changing the camera clock.
// These adapters only run in the local framing benchmark.
import {change} from './profile18.mjs'
export function frameTrial(worker,network,variant) {
  if (variant==='border') {
    worker=change(worker,'ctx.getImageData(0, 0, width, height)',
      'ctx.getImageData(-1,-1,width+2,((height+31)&~31)+2)')
    network=change(network,'data.length !== width * height * 4','data.length !== (width+2)*(((height+31)&~31)+2)*4')
    const from=network.indexOf('    // Workspace B also')
    const to=network.indexOf('    const proposals',from)
    network=network.slice(0,from)+'    image.set(data)\n'+network.slice(to)
  } else if (variant==='rgba') {
    network=change(network,'    const image = new Uint8Array(memory.buffer, b, (padded + 2) * stride)',
      '    const image = new Uint32Array(memory.buffer, b, (padded + 2) * stride/4)\n    const rgba=new Uint32Array(data.buffer,data.byteOffset,width*height)')
    network=network.replace('stride + 4)','width+3)').replace('const row = (1 + y) * stride + 4','const row = (1+y)*(width+2)+1')
      .replace('image.set(data.subarray(y * width * 4, (y + 1) * width * 4), row)','image.set(rgba.subarray(y*width,(y+1)*width),row)')
      .replace('row + width * 4, row + width * 4 + 8','row + width, row + width + 2')
      .replace('(height + 1) * stride)', '(height+1)*(width+2))')
  } else if (variant==='read') {
    worker=change(worker,"{ alpha: false })","{alpha:false,willReadFrequently:true})")
  } else if (variant!=='release') throw Error('Unexpected framing benchmark')
  return {worker,network}
}
