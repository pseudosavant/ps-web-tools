import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

export function change(source,needle,value) {
  assert.equal(source.split(needle).length,2,'Expected one profiling site '+needle)
  return source.replace(needle,()=>value)
}

export async function profile18(trial,dir,webgpu) {
  const read=async file=>trial.get(file)??await readFile(resolve(dir,file),'utf8')
  const renderer=webgpu?'longpipe-webgpu.js':'longpipe-webgl.js'
  let source=await read(renderer)
  function swap(needle,value) {source=change(source,needle,value)}
  if(webgpu) {
    source="import {timestamp18} from './benchmarks/hd/profile18.js'\n"+source
    swap("requiredFeatures: half ? ['shader-f16'] : []",
      "requiredFeatures: ['timestamp-query',...(half?['shader-f16']:[])]")
    swap('const jobs = []','const trace=globalThis.trace18=timestamp18(device)\n  const jobs = []')
    const chunk='vendor/background-effects/longpipe/chunk-KQYMSN5C.js'
    trial.set(chunk,change(await read(chunk),'this.batchEncoder().beginComputePass()',
      "this.batchEncoder().beginComputePass({timestampWrites:globalThis.trace18.pass('inference')})"))
    if(source.includes('const horizontal = encoder.beginComputePass()')) {
      swap('const horizontal = encoder.beginComputePass()',"const horizontal = encoder.beginComputePass({timestampWrites:trace.pass('isolateAndHorizontal')})")
    }
    swap('const pass = encoder.beginRenderPass({',
      `const stage = typeof risk18!=='undefined' && program===risk18?'risk':typeof lift18!=='undefined' && program===lift18?'correction':program===refine?'history':program===reduce?'isolate':typeof across!=='undefined'&&program===across?'horizontal':program===down?'vertical':program===finish?'composite':''
      const pass = encoder.beginRenderPass({
        timestampWrites:trace.pass(stage),`)
    swap('device.queue.copyExternalImageToTexture({ source: frame }',
      "trace.begin('upload')\n        device.queue.copyExternalImageToTexture({ source: frame }")
    swap('gpu.batch(() => {',"trace.begin('submit')\n        gpu.batch(() => {")
    swap('const output = canvas.transferToImageBitmap()',
      "trace.begin('present')\n        const output = canvas.transferToImageBitmap()\n        trace.begin()")
  } else {
    source="import {elapsed18} from './benchmarks/hd/profile18.js'\n"+source
    swap('const gpu = lib.WebGLBackend.create',
      'const trace=globalThis.trace18=elapsed18(gl)\n  const gpu = lib.WebGLBackend.create')
    const mark=(needle,name,variable='trace')=>swap(needle,variable+".mark('"+name+"')\n        "+needle)
    mark('upload(source, frame)','upload')
    mark('gl.useProgram(resize.program)','ingest')
    mark('network.run()','inference')
    mark('if (resized) history.reset?.()','history')
    if(source.includes('matte=correction.refresh('))mark('matte=correction.refresh(','correction')
    for(const [needle,name] of [['isolate.draw(a, source, matte)','isolate'],['blur.draw(b, a.texture, matte)','horizontal'],['blur.draw(a, b.texture, matte)','vertical']])
      mark(needle,name,'globalThis.trace18')
    mark('gl.useProgram(finish.program)','composite')
    swap('return canvas.transferToImageBitmap()',
      "trace.mark('present')\n        const image18=canvas.transferToImageBitmap()\n        trace.mark()\n        return image18")
  }
  trial.set(renderer,source)
  const worker='longpipe-worker.js',controller='longpipe-effects.js'
  trial.set(worker,change(await read(worker),'self.postMessage({ output,',
    'const profile18=finish ? await globalThis.trace18.collect() : undefined\n    self.postMessage({ output, profile18,'))
  trial.set(controller,change(await read(controller),'pending.resolve(output)',
    'if (data.profile18) globalThis.profile18=data.profile18\n    pending.resolve(output)'))
}
