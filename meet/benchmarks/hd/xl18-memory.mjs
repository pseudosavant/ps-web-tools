// More compact interchange between the wide inference and history kernels.
// Preserve the unmodified camera texture for final compositing.
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'
export const ioModes18=['xlAlpha18','xlBundle18','xlColor18']

// Construct the nearest half value explicitly for each nonnegative byte.
// Except for zero the normalized components are all normal binary16 values.
// The denominator 255 is odd, so none lies at a rounding midpoint.
const normalized18=`
    fn colorXL18(word:u32)->vec4h {
      let values=vec4f(unpack4xU8(word))*(1./255.);
      let bits=(bitcast<vec4u>(values)+vec4u(4096u))&vec4u(0xffffe000u);
      return vec4h(bitcast<vec4f>(bits));
    }
`

export function memoryXL18(source,flags) {
  const scalar=flags.includes('xlAlpha18'),bundle=flags.includes('xlBundle18')
  const tile=flags.includes('xlRGB18'),color=flags.includes('xlColor18')
  const swap=(a,b)=>{source=change(source,a,b)}
  const scope=(fn,a,b)=>{
    const i=source.indexOf('function '+fn+'('),j=source.indexOf('function ',i+10)
    assert.ok(i>=0 && j>i)
    source=source.slice(0,i)+change(source.slice(i,j),a,b)+source.slice(j)
  }
  if(color) {
    // Only the first and last jobs read the original camera storage.
    scope('startXL18','var<storage,read> src:array<V>;','var<storage,read> src:array<u32>;'+normalized18)
    const address="src[at ${index<0?'-':'+'} ${Math.abs(index)}u]"
    swap(address,'colorXL18('+address+')')
    const detail='@binding(1) var<storage,read> detail:array<V>;'
    scope('tileXL18',detail,
      "@binding(1) var<storage,read> detail:array<${cat?'V':'u32'}>;"+normalized18)
    swap('colors[i]=detail[pos.y*${w}u+pos.x];',
      "colors[i]=${cat?'':'colorXL18('}detail[pos.y*${w}u+pos.x]${cat?'':')'};")
  }
  if(!scalar && !bundle)return source
  const value='1./(1.+exp(-v))'
  if(tile) {
    if(scalar) {
      swap('storage(gpu,w*h)}:gpu.tensor(h,w,4)','storage(gpu,w*h)}:gpu.tensor(h,w,1)')
      swap("dst:array<${cat?'vec2h':'V'}>","dst:array<${cat?'vec2h':'f16'}>")
      swap("'V("+value+",0,0,0)'","'"+value+"'")
    } else {
      swap("'V("+value+",0,0,0)'","'V("+value+",colors[at+'+(pitch+1+l)+'u].xyz)'")
    }
  } else {
    if(scalar) {
      swap('const output = gpu.tensor(h, w, 4)','const output = gpu.tensor(h, w, 1)')
      swap('var<storage,read_write> dst:array<V>;\n    var<workgroup> tile:array<vec2h,324>;',
        'var<storage,read_write> dst:array<f16>;\n    var<workgroup> tile:array<vec2h,324>;')
      swap(' = V('+value+',0,0,0);',' = '+value+';')
    } else {
      swap(' = V('+value+',0,0,0);',' = V('+value+',rgb[id.y*${w}u+id.x].xyz);')
    }
  }
  return source
}

export function historyXL18(code,flags) {
  function once(a,b) {
    if(code.split(a).length!==2)throw Error('Unexpected XL history input '+a)
    code=code.replace(a,()=>b)
  }
  if(flags.includes('xlAlpha18')) {
    once('alpha: array<T>;','alpha: array<f16>;')
    once('alpha[i].r','alpha[i]')
    once('alpha[index].r','alpha[index]')
  }
  if(flags.includes('xlBundle18')) {
    // The scene-cut detector still uses the original nine input samples.
    once('rgb[i].rgb','alpha[i].gba')
    once('rgb[index].rgb','alpha[index].gba')
  }
  if(flags.includes('xlColor18')) {
    once('rgb: array<T>;','rgb: array<u32>;')
    code=normalized18+code.replace(/rgb\[([^\]]+)\]\.rgb/g,(_,idx)=>`colorXL18(rgb[${idx}]).xyz`)
  }
  return code
}

export function ioRendererXL18(source,flags) {
  if(!flags.some(k=>ioModes18.includes(k)))return source
  if(flags.includes('xlColor18') && source.includes('compact ? 3 : 4')) {
    // The legacy graph supplies no inputChannels, so compact stays false.
    source=change(source,'const input = gpu.tensor(height, width, compact ? 3 : 4)',
      'const input = {...gpu.tensor(height,width,2),c:4}')
    source=change(source,"rgb: array<${compact ? 'f16' : 'T'}>;",'rgb: array<u32>;')
    source=change(source,'rgb[i] = color;', 'rgb[i] = pack4x8unorm(vec4f(box(uv, size), 1.));')
  } else if(flags.includes('xlColor18')) {
    source=change(source,'const input = gpu.tensor(height, width, 4)',
      'const input = {...gpu.tensor(height,width,2),c:4}')
    source=change(source,'@binding(2) var<storage, read_write> rgb: array<T>;',
      '@binding(2) var<storage, read_write> rgb: array<u32>;')
    source=change(source,'rgb[id.y * ${width}u + id.x] = T(',
      'rgb[id.y * ${width}u + id.x] = pack4x8unorm(')
  }
  return 'const normalized18='+JSON.stringify(normalized18)+'\n'+historyXL18.toString()+'\n'+change(source,'+ optimized.historyWGSL',
    '+ historyXL18(optimized.historyWGSL,'+JSON.stringify(flags)+')')
}
