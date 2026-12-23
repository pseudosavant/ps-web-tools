// Experiments are generated only inside the local benchmark route.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {change} from './profile18.mjs'

const cache = new Map()
const base = '44825d35a1cd1b2cc01ccb70a5c45e91517c9497'

// Compute several adjacent convolutions together. Each input row contributes
// to the same taps in the original order. Optionally fetch two RGB pixels as
// three aligned pairs of halves, and the preceding single pixel separately.
function stretch(s, nx, ny, pairs, sx, sy) {
  const start=s.indexOf('    @compute @workgroup_size(16,8)')
  const end=s.indexOf('  return operation(',start)
  assert.ok(start>=0&&end>start)
  const lines=[]
  if(pairs)s=s.replace('camera:${rgb}', 'camera:array<vec2h>;')
  const form=(x,y)=>'s'+x+'_'+y
  for(let y=0;y<ny;y++)for(let x=0;x<nx;x++)lines.push('var '+form(x,y)+' = bias[0];')
  for(let i=0;i<=2*ny;i++){
    if(!i)lines.push('if (id.y != 0u) {')
    lines.push('{')
    lines.push('let row = at '+(i?'+' :'-')+' ${x.w * '+Math.abs(i-1)+'}u;')
    lines.push('var a0 = V(0);')
    if(pairs) {
      lines.push('let u = row/2u*3u;')
      lines.push('if(id.x != 0u) { a0 = V(camera[u-2u].y, camera[u-1u], 1.); }')
      for(let j=0;j<nx;j++){
        lines.push(`let tmp${j} = camera[u+${3*j+1}u];
          let a${j*2+1} = V(camera[u+${3*j}u], tmp${j}.x, 1.);
          let a${j*2+2} = V(tmp${j}.y, camera[u+${3*j+2}u], 1.);`)
      }
    } else {
      lines.push('if(id.x != 0u) { a0 = colorAt(row-1u); }')
      for(let j=1;j<=2*nx;j++) lines.push(`let a${j} = colorAt(row+${j-1}u);`)
    }
    for(let y=0;y<ny;y++) if(i>=y*2&&i<=y*2+2){
      for(let k=0;k<3;k++)for(let x=0;x<nx;x++){
        lines.push(`${form(x,y)} += weights[${(i-2*y)*3+k}u]*a${x*2+k};`)
      }
    }
    lines.push('}')
    if(!i)lines.push('}')
  }
  for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
    lines.push(`dst[(id.y*${ny}u+${y}u)*\${w}u+id.x*${nx}u+${x}u] = max(${form(x,y)},V(0));`)
  }
  const code=`    @compute @workgroup_size(${sx},${sy})
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x*${nx}u >= \${w}u || id.y*${ny}u >= \${h}u) { return; }
      let at = (id.y*${ny}u*\${x.w}u + id.x*${nx}u)*2u;
      ${lines.join('\n      ')}
    }\`, [x.buffer, gpu.upload(layer.weights).buffer, gpu.upload(layer.bias).buffer, output.buffer],
    Math.ceil(w / ${sx*nx}), Math.ceil(h / ${sy*ny}))
`
  return s.slice(0,s.indexOf('    @compute @workgroup_size(16,8)'))+code+s.slice(s.indexOf('  return operation('))
}

// Reuse one packed coefficient across adjacent pixels. Keep channel,
// quantization and storage order unchanged, including the residual path.
function pixels(s, lanes, columns, stage) {
  const start=s.indexOf('  const run = kernel(gpu, `',s.indexOf('function pointwise('))
  const end=s.indexOf('  return operation(',start)
  assert.ok(start>=0&&end>start)
  const enabled=stage==='shallow'?'w*h>=512':stage==='expand'?'expand':stage==='project'?'!expand':'true'
  const code=`  const count = ${enabled} && (w*h)%${lanes}===0 ? ${lanes} : 1
  const channels = count===1 ? 2 : ${columns}
  const run = kernel(gpu, \`
    @group(0) @binding(0) var<storage,read> src:array<\${count===1?'u32':'vec'+count+'u'}>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<\${narrow?'u32':'V'}>;
    \${expand?'@group(0) @binding(4) var<storage,read> scales:array<f32>;':''}
    \${skip?'@group(0) @binding(4) var<storage,read> residual:array<V>;':''}
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= \${w*h/count}u) { return; }
      let j = id.y * \${channels}u;
      \${repeat(channels*count, i=>\`var v\${i} = vec4i(0);\`)}
      for (var k=0u; k<\${groups}u; k++) {
        let a = src[k*\${w*h/count}u+id.x];
        \${repeat(channels, i=>\`{
          let m = weights[(j+\${i}u)*\${groups}u+k];
          \${repeat(count, b=>\`v\${i*count+b} += \${dot(count===1?'a':'a['+b+']')};\`)}
        }\`)}
      }
      \${repeat(channels*count, i=>\`{
        let c = j+\${Math.floor(i/count)}u;
        let pixel = id.x*\${count}u+\${i%count}u;
        let p = c*\${w*h}u+pixel;
        let value = V(vec4f(v\${i})*params[\${out}u+c] \${expand?'* scales[pixel]':''}+params[c]);
        dst[p] = \${result};
      }\`)}
    }\`, buffers, Math.ceil(w * h / count / 64), out / channels)
`
  return s.slice(0,start)+code+s.slice(end)
}

export function trials22(trial, flags) {
  if(flags.has('release'))return
  for(const file of trial.keys()){
    if(!cache.has(file))cache.set(file,execFileSync('git',['show',base+':meet/'+file],{encoding:'utf8'}))
    trial.set(file,cache.get(file))
  }
  const xl='longpipe-xl.js'
  for(const flag of flags) {
    const matrix=/^(shallow|expand|project|all)(2|4)(1|2)$/.exec(flag)
    if(matrix) {
      const file='longpipe-integer.js'
      trial.set(file,pixels(trial.get(file),Number(matrix[2]),Number(matrix[3]),matrix[1]))
      flags.delete(flag)
    }
    const block=/^(load|pair)([124])([124])(?:x(8|16|32|64)x(1|2|4|8|16))?$/.exec(flag)
    if(block){
      const [,read,x,y,sx=16,sy=8]=block
      trial.set(xl,stretch(trial.get(xl),+x,+y,read==='pair',+sx,+sy))
      flags.delete(flag)
    }
    const geom=/^shape(8|16|32|64)x(1|2|4|8|16)$/.exec(flag)
    if(geom){
      const [,x,y]=geom
      let s=change(trial.get(xl),'@workgroup_size(16,8)','@workgroup_size('+x+','+y+')')
      s=change(s,'Math.ceil(w / 16), Math.ceil(h / 8)','Math.ceil(w / '+x+'), Math.ceil(h / '+y+')')
      trial.set(xl,s)
      flags.delete(flag)
    }
  }
}
