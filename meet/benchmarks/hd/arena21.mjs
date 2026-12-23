// No kernel math changes here. Reuse allocation slots after the last
// consumer and keep the padding, residual, skip and output buffers live.
import {change} from './profile18.mjs'

export function arena21(files,option) {
  let code=files.get('longpipe-integer.js')
  const swap=(a,b)=>{code=change(code,a,b)}
  if(option!=='arenaLate')swap("scratch(gpu, 'dynamic', pixels * groups)","scratch(gpu, 'depthwise', pixels * groups)")
  if(option!=='arenaEarly'){
    swap('high ? storage(gpu, count)',"high ? scratch(gpu, 'expansion', count)")
    swap('} : gpu.tensor(h, w, out * 4)',"} : {w,h,c:out*4,buffer:scratch(gpu,'depthwise',2*w*h*out)}")
    swap('const output = gpu.tensor(2 * h, 2 * w, c)',"const output = {w:w*2,h:h*2,c,buffer:scratch(gpu,'expansion',2*w*h*c)}")
    swap('pair: true, buffer: storage(gpu, w * h)',"pair: true, buffer: scratch(gpu,'depthwise',w*h)")
    swap('export { repeat, storage, kernel, operation, dot }','export { repeat, storage, kernel, operation, dot, scratch }')
    let xl=files.get('longpipe-xl.js')
    xl=change(xl,'repeat, storage, kernel','repeat, storage, scratch, kernel')
    xl=change(xl,'low.buffer.size === w * h','low.buffer.size >= w * h')
    xl=change(xl,'buffer: storage(gpu, w * h)',"buffer: scratch(gpu,'expansion',w*h)")
    files.set('longpipe-xl.js',xl)
  }
  files.set('longpipe-integer.js',code)
}
