import assert from 'node:assert/strict'
import {change} from './profile18.mjs'

const rules={
  quad:'true',quadIn:'expand',quadOut:'!expand',quadDeep:'w*h<=256',quadWide:'w*h>256',
  eight:'out%8===0', single:'false',oneDeep:'false', group32:'false',
  spread:'false',tight:'false',tightQuad:'true',vector:'false',vector4:'false',
  dense8:'w*h>256',post:'false'
}
export const matrixChoices=Object.keys(rules)
export function matrix21(s,name) {
  assert.ok(Object.hasOwn(rules,name))
  const start=s.indexOf('function pointwise('),end=s.indexOf('function byteRows(',start)
  assert.ok(start>0&&end>start)
  let src=s.slice(start,end)
  const swap=(a,b)=>{src=change(src,a,b)}
  const n=name==='eight'||name==='dense8'?8:4
  const wide=name==='single'?'1':name==='oneDeep'?'w*h<256?1:2':
    rules[name]==='false'?'2':`${rules[name]} && out%${n}===0 ? ${n} : 2`
  const local=name==='group32'?'w*h<256?32:64':name==='spread'?'w*h>256?128:64':'64'
  const flat=['tight','tightQuad'].includes(name)
  if(name==='post')swap('if (gpu.xl?.project && !expand','if (false && !expand')
  swap('  const run = kernel(gpu, `',`  const lanes=${wide}, local=${local}
  const run = kernel(gpu, \``)
  swap('@workgroup_size(64)','@workgroup_size(${local})')
  swap('      let j = id.y * 2u;\n      var v0 = vec4i(0);\n      var v1 = vec4i(0);',
    '      let j = id.y * ${lanes}u;\n      ${repeat(lanes,i=>`var v${i} = vec4i(0);`)}')
  src=src.replaceAll('repeat(2, i','repeat(lanes, i')
  if(flat){
    swap('      if (id.x >= ${w*h}u) { return; }\n      let j = id.y * ${lanes}u;',
      '      if (id.x >= ${w*h*out/lanes}u) { return; }\n      let j = (id.x / ${w*h}u) * ${lanes}u;\n      let pixel=id.x%${w*h}u;')
    src=src.replace('u+id.x];','u+pixel];').replace('u + id.x;','u + pixel;').replace('scales[id.x]','scales[pixel]')
  }
  if(name==='vector'||name==='vector4') {
    const roll=name==='vector'?2:4
    const a=src.indexOf('      for (var k=0u;'),b=src.indexOf('      ${repeat(lanes, i => `{\n        let c',a)
    assert.ok(a>0 && b>a)
    src=src.slice(0,a)+`      for (var k=0u; k<\${groups}u; k+=\${groups%${roll}?2:${roll}}u) {
        \${repeat(groups%${roll}?2:${roll},r=>\`{
          let a = src[(k+\${r}u)*\${w*h}u+id.x];
          \${repeat(lanes, i => \`{
            let m = weights[(j+\${i}u)*\${groups}u+k+\${r}u];
            v\${i} += \${dot('a')};
          }\`)}
        }\`)}
      }
`+src.slice(b)
  }
  swap('Math.ceil(w * h / 64), out / 2)',flat?'Math.ceil(w * h * out / lanes / local))':'Math.ceil(w * h / local), out / lanes)')
  return s.slice(0,start)+src+s.slice(end)
}
