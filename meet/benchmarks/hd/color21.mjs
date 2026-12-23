// XL stores RGB in four half-floats. Exercise representations that omit the
// constant last component. Keep reads identical in the stem, head and history.
import { change } from './profile18.mjs'
export function color21(files,mode) {
  const half=mode==='rgb3' || mode==='rgB'
  const words=half ? 3 : 2
  const type=half ? 'f16':'u32'
  let read, write
  if(mode==='rgb3') {
    read='return vec4h(raw[3u*i],raw[3u*i+1u],raw[3u*i+2u],1.);'
    write='rgb[3u*i]=c.x; rgb[3u*i+1u]=c.y; rgb[3u*i+2u]=c.z;'
  } else if(mode==='rgB'){
    read='let n=arrayLength(&raw)/3u; return vec4h(raw[2u*i],raw[2u*i+1u],raw[2u*n+i],1.);'
    write='rgb[2u*i]=c.x; rgb[2u*i+1u]=c.y; rgb[2u*u32(size.x*size.y)+i]=c.z;'
  } else if(mode==='rgb8'){
    read='return vec4h(unpack4x8unorm(raw[i]));'
    write='rgb[i]=pack4x8unorm(vec4f(c));'
  } else {
    const m=mode==='rgb10'?[10,10,10]:mode==='rgb11'?[11,11,10]:[10,12,10]
    const max='vec3u('+m.map(n=>2**n-1+'u').join(',')+')'
    const shift=`vec3u(0u,${m[0]}u,${m[0]+m[1]}u)`
    read=`let v=(vec3u(raw[i])>>${shift})&${max}; return vec4h(vec3h(vec3f(v)/vec3f(${max})),1.);`
    write=`let z=vec3u(round(vec3f(c.xyz)*vec3f(${max})))<<${shift}; rgb[i]=z.x|z.y|z.z;`
  }
  const decl=`array<${type}>;\n    fn read21(i:u32)->vec4h{${read}}`
  let s=files.get('longpipe-webgpu.js')
  s=change(s,'var<storage, read_write> rgb: array<T>;',`var<storage, read_write> rgb: array<${type}>;`)
  s=change(s,'rgb[id.y * ${width}u + id.x] = T(vec4f(box(uv, size), 1.));',
    'let i=id.y * ${width}u + id.x; let c=T(vec4f(box(uv, size), 1.)); '+write)
  s=change(s,'const input = gpu.tensor(height, width, 4)',`const input = gpu.tensor(height, width, ${words}); input.c=4`)
  files.set('longpipe-webgpu.js',s)
  s=files.get('longpipe-xl.js')
  s=change(s,'@binding(0) var<storage,read> src:array<V>;','@binding(0) var<storage,read> raw:'+decl)
  s=s.replace(/src\[(at .*?)\];/,'read21($1);')
  s=change(s,'@binding(1) var<storage,read> detail:array<V>;',
    '@binding(1) var<storage,read> ${intermediate?"detail:array<V>;":'+JSON.stringify('raw:'+decl)+'}')
  s=change(s,'colors[i] = detail[pos.y*${w}u+pos.x];',
    'colors[i] = ${intermediate?"detail[":"read21("}pos.y*${w}u+pos.x${intermediate?"]":")"};')
  files.set('longpipe-xl.js',s)
  s=files.get('longpipe-history-wg.js')
  s=change(s,'rgb: array<T>;','raw: '+decl).replace(/rgb\[(.*?)\]\.rgb/g,'read21($1).rgb')
  files.set('longpipe-history-wg.js',s)
}
