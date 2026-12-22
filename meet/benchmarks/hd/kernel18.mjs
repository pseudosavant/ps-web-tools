// Source transformations for the protected camera worker and graph runner.
// Each layout is private to the operations sharing the intermediate buffer.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'

export const kernelModes18=Object.freeze([
  'plan18','slide18','pair18','cols18','join18','bank18','pad18','reuse18',
  'quart18','box18','order18','duo18','line18','planes18','swizzle18','rgbTile18','tilePair18','stemFold18'
])

function replace(source,site,text) {
  assert.equal(source.split(site).length,2,'Expected a single kernel site '+site)
  return source.replace(site,()=>text)
}

function edit(source,begin,end,fn) {
  const i=source.indexOf('function '+begin+'(')
  const j=source.indexOf('function '+end+'(',i)
  assert.ok(i>=0 && j>i,'Expected block '+begin)
  return source.slice(0,i)+fn(source.slice(i,j))+source.slice(j)
}

// Process one horizontal strip of three adjacent filter taps at a time.
// Across two outputs the four source samples occur in overlapping triples.
// Integer accumulation order cannot affect the final floating point scale.
function strips18(from,to,name,groups,out,plane,vector) {
  const words=vector?`
      let index=(p+g*${plane}u)/2u;
      let left=src[index];
      let right=src[index+1u];
      let t0=left.x;
      let t1=left.y;
      let t2=right.x;
      let t3=right.y;`
    :repeat(4,i=>`let t${i}=src[p+g*${plane||1}u+${plane?i:i*groups}u];`)
  return `
    for (var g=${from}u; g<${to}u; g++) {
      ${words}
      ${repeat(3,i=>`{
        let m=weights[base+g+${i*out*groups}u];
        ${name}0+=${dot('t'+i)};
        ${name}1+=${dot('t'+(i+1))};
      }`)}
    }`
}

function decoder18(source,plan,slide,vector) {
  source=edit(source,'decoder','upsample',s=>{
    if(plan) {
      s=replace(s,'const count = (w + 2) * (h + 2) * groups',
        'const plane=(w+2)*(h+2), count=plane*groups')
      assert.equal(s.split('dst[pos] = pack4xI8(u);').length,3)
      s=s.replaceAll('dst[pos] = pack4xI8(u);','dst[g*${plane}u+pos/${groups}u] = pack4xI8(u);')
      s=replace(s,'+x+k%3u)*${groups}u;', '+x+k%3u);')
      s=replace(s,"${high ? `((y+1u)*${w+2}u+x+1u)` : `(y*${w}u+x)`}*${out}u+id.z;",
        "${high ? `(y+1u)*${w+2}u+x+1u+id.z*${plane}u` : `(y*${w}u+x)*${out}u+id.z`};")
      s=replace(s,'dst[i+${j*out}u]','dst[i+${high ? j : j*out}u]')
      if(!slide)s=replace(s,'src[p+g+${i*groups}u]','src[p+g*${plane}u+${i}u]')
      if(vector)s=replace(s,'src:array<u32>;', 'src:array<vec2u>;')
    }
    if(slide) {
      const i=s.indexOf('  const branch =')
      const j=s.indexOf('  const run =',i)
      assert.ok(i>0 && j>i)
      s=s.slice(0,i)+`  const branch=(from,to,name)=>strips18(from,to,name,groups,out,${plan?'plane':0},${vector})\n`+s.slice(j)
      s=replace(s,'for (var k=0u; k<9u; k++)','for (var k=0u; k<9u; k+=3u)')
    }
    return s
  })
  return slide ? strips18.toString()+'\n'+source : source
}

// Reorganize the transient byte tensors only. Preserve pixel-major FP16
// tensors for the residual path and the decoder skip connections.
function columns18(source) {
  source=edit(source,'packDynamic','pointwise',s=>
    replace(s,'dst[base+i] = pack4xI8','dst[i*${pixels}u+id.x] = pack4xI8'))
  source=edit(source,'pointwise','byteRows',s=>{
    s=replace(s,'src[id.x*${groups}u+k]','src[k*${w*h}u+id.x]')
    return replace(s,'dst[p] = ${result}',"dst[${narrow ? `c*${w*h}u+id.x` : 'p'}] = ${result}")
  })
  source=edit(source,'byteDepthwise','depthwise',s=>{
    s=replace(s,'src[(y*${x.w}u+x)*${groups}u+g]','src[g*${x.w*x.h}u+y*${x.w}u+x]')
    s=replace(s,'let g = id.x % ${groups}u;','let g = id.x / ${w*h}u;')
    return replace(s,'let p = id.x / ${groups}u;','let p = id.x % ${w*h}u;')
  })
  return edit(source,'depthwise','decoder',s=>
    replace(s,'dst[id.x] = pack4xI8','dst[g*${w*h}u+p] = pack4xI8'))
}

// The penultimate layer reads eight consecutive words per pixel. Rearrange
// the workgroup tile only, making adjacent pixels adjacent during those reads.
function banks18(source) {
  return edit(source,'byteHead','head',s=>{
    s=replace(s,'feature[i]=word;', 'feature[(i%8u)*324u+i/8u]=word;')
    s=replace(s,'+local.x+k%3u)*8u;', '+local.x+k%3u);')
    return replace(s,'let a=feature[p+j];','let a=feature[p+j*324u];')
  })
}

// Each row in a workgroup computes eight channels per pixel. After one
// barrier every row can see the maximum of all rows for that pixel.
// The FP16 residual path remains intact. No thread exits before the barrier.
function projection18(gpu,x,skip,params,output,cols) {
  const count=x.w*x.h,groups=x.c/4,out=output.c/4,rows=out/2
  const width=rows===2?32:rows===3?16:rows===5?8:4
  check(Number.isInteger(rows) && count%width===0 && rows*width<=64)
  const packed=storage(gpu,count*out),scales=storage(gpu,count)
  output.dynamic18={buffer:packed,scales}
  const buffers=[x.buffer,...params,output.buffer,packed,scales]
  if(skip)buffers.push(skip.buffer)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @group(0) @binding(4) var<storage,read_write> words:array<u32>;
    @group(0) @binding(5) var<storage,read_write> scales:array<f32>;
    ${skip?'@group(0) @binding(6) var<storage,read> residual:array<V>;':''}
    var<workgroup> peaks:array<f32,${width*rows}>;
    @compute @workgroup_size(${width},${rows})
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) lane:vec3u) {
      let j=id.y*2u;
      var v0=vec4i(0);
      var v1=vec4i(0);
      for(var k=0u;k<${groups}u;k++) {
        let a=src[${cols?`k*${count}u+id.x`:`id.x*${groups}u+k`}];
        ${repeat(2,i=>`{
          let m=weights[(j+${i}u)*${groups}u+k];
          v${i}+=${dot('a')};
        }`)}
      }
      ${repeat(2,i=>`
      let c${i}=j+${i}u;
      let p${i}=id.x*${out}u+c${i};
      let r${i}=V(vec4f(v${i})*params[${out}u+c${i}]+params[c${i}])${skip?`+residual[p${i}]`:''};
      dst[p${i}]=r${i};`)}
      let pairMax=max(abs(vec4f(r0)),abs(vec4f(r1)));
      peaks[lane.y*${width}u+lane.x]=max(max(pairMax.r,pairMax.g),max(pairMax.b,pairMax.a));
      workgroupBarrier();
      var peak=0.00001;
      for(var i=0u;i<${rows}u;i++) {
        peak=max(peak,peaks[i*${width}u+lane.x]);
      }
      let scale=peak/127.;
      if(lane.y==0u) {scales[id.x]=scale;}
      let inverse=1./scale;
      ${repeat(2,i=>`
      words[${cols?`c${i}*${count}u+id.x`:`p${i}`}]=pack4xI8(vec4i(round(vec4f(r${i})*inverse)));`)}
    }`,buffers,count/width)
  return operation(gpu,output,run)
}

function joined18(source,cols) {
  return projection18.toString()+'\n'+replace(source,
    'const packed = expand ? packDynamic(gpu, x) : x',
    `if (!expand) return projection18(gpu,x,skip,params,output,${cols})
  const packed=x.dynamic18
  check(packed?.buffer && packed.scales)`)
}

// Store each expansion in a zero-initialized two-pixel border. Byte zero
// is a genuine zero here. Only the depthwise consumer flips the sign bit.
function padding18(source,cols) {
  source=edit(source,'pointwise','byteRows',s=>{
    s=replace(s,'const narrow = expand && out !== 32',`const narrow = expand && out !== 32
  const area18 = (w+4)*(h+4)`)
    s=replace(s,'buffer: storage(gpu, w * h * out)','buffer: storage(gpu, area18 * out)')
    const dst=cols?"dst[${narrow ? `c*${w*h}u+id.x` : 'p'}]":"dst[p]"
    const slot=cols?'c*${area18}u+at18':'at18*${out}u+c'
    return replace(s,dst+' = ${result};',`\${narrow?\`let at18=(id.x/\${w}u+2u)*\${w+4}u+id.x%\${w}u+2u;
        dst[${slot}] = \${result};\`:\`dst[p] = \${result};\`}`)
  })
  return edit(source,'byteDepthwise','depthwise',s=>{
    s=replace(s,'if (x >= ${x.w}u || y >= ${x.h}u) { return 0u; }','')
    s=replace(s,'y*${x.w}u+x','y*${x.w+4}u+x')
    if(cols)s=replace(s,'g*${x.w*x.h}u','g*${(x.w+4)*(x.h+4)}u')
    s=replace(s,'- ${ox}u;', '+ ${2-ox}u;')
    return replace(s,'- ${oy}u;','+ ${2-oy}u;')
  })
}

// The four arrays never alias within one dispatch. The next writer for
// each role follows the last reader. Never recycle an FP16 skip tensor.
function transient18(gpu,role,words,key=role) {
  const limit=role==='halo'?words:gpu.canvas.width*gpu.canvas.height*
    ({expansion:3/2,depthwise:9/16,dynamic:1/4,scale:1/16})[role]
  check(limit>=words && Number.isInteger(limit))
  if(!gpu.pool18.has(key))gpu.pool18.set(key,storage(gpu,limit))
  const buffer=gpu.pool18.get(key)
  check(buffer.size===4*limit)
  return buffer
}

function reuse18(source,pad,join) {
  source=replace(source,'gpu.pipelines = new Map()','gpu.pipelines = new Map()\n  gpu.pool18 = new Map()')
  source=edit(source,'pointwise','byteRows',s=>pad?
    replace(s,'storage(gpu, area18 * out)',"transient18(gpu,'halo',area18*out,'halo-'+w+'-'+h+'-'+out)"):
    replace(s,'storage(gpu, w * h * out)',"transient18(gpu,'expansion',w*h*out)"))
  source=edit(source,'byteDepthwise','depthwise',s=>
    replace(s,'storage(gpu, w * h * groups)',"transient18(gpu,'depthwise',w*h*groups)"))
  source=edit(source,'depthwise','decoder',s=>
    replace(s,'storage(gpu, count)',"transient18(gpu,'depthwise',count)"))
  if(join)source=replace(source,'const packed=storage(gpu,count*out),scales=storage(gpu,count)',
    "const packed=transient18(gpu,'dynamic',count*out),scales=transient18(gpu,'scale',count)")
  else source=replace(source,'const buffer = storage(gpu, pixels * groups), scales = storage(gpu, pixels)',
    "const buffer=transient18(gpu,'dynamic',pixels*groups),scales=transient18(gpu,'scale',pixels)")
  return transient18.toString()+'\n'+source
}

// Reorder 16-byte weight vectors after quantization, never the channels
// within a vector. The output group becomes the outer index. Each inner
// loop then consumes a contiguous row or a complete 3 by 3 filter.
function reorder18(bytes,groups,out,box) {
  const src=new Uint32Array(bytes.buffer)
  const dst=new Uint32Array(src.length)
  for(let z=0;z<out;z++)for(let k=0;k<9;k++)for(let g=0;g<groups;g++) {
    const p=4*((k*out+z)*groups+g)
    const q=4*(box?(z*groups+g)*9+k:((z*3+Math.floor(k/3))*groups+g)*3+k%3)
    for(let i=0;i<4;i++)dst[q+i]=src[p+i]
  }
  bytes.set(new Int8Array(dst.buffer))
}

// The same aligned pairs serve a 2 × 1 strip, a 4 × 1 strip or a 2 × 2
// square. Always load complete pairs, including real zero padding.
function patch18(from,to,name,groups,out,plane,wide,rows,stride,order) {
  const pairs=wide/2+1
  const lines=rows===2?4:1
  const taps=rows===2?9:3
  return `
    for(var g=${from}u;g<${to}u;g++) {
      let index=(p+g*${plane}u)/2u;
      ${repeat(pairs*lines,i=>`let t${i}=src[index+${Math.floor(i/pairs)*stride/2+i%pairs}u];`)}
      ${repeat(taps,k=>`{
        let m=weights[base+g*${order?taps:1}u+${order?k:k*out*groups}u];
        ${repeat(wide*rows,i=>{
          const x=i%wide+k%3,y=Math.floor(i/wide)+Math.floor(k/3)
          const v='t'+(y*pairs+Math.floor(x/2))+(x%2?'.y':'.x')
          return name+i+'+='+dot(v)+';'
        })}
      }`)}
    }`
}

function patches18(source,quart,box,order,planes) {
  if(order) {
    source=reorder18.toString()+'\n'+replace(source,
      'return [upload(gpu, packed), upload(gpu, params)]',
      `if (taps===9)reorder18(packed,groups,out,${box})\n  return [upload(gpu, packed), upload(gpu, params)]`)
  }
  source=replace(source,strips18.toString(),patch18.toString())
  return edit(source,'decoder','upsample',s=>{
    s=replace(s,'const branch=(from,to,name)=>strips18(from,to,name,groups,out,plane,true)',
      `const wide=${quart?'w%4===0?4:2':'2'},rows=${box?2:1}
  check(h%rows===0)
  const branch=(from,to,name)=>patch18(from,to,name,groups,out,plane,wide,rows,w+2,${order})`)
    s=replace(s,'let x = id.x * 2u;', 'let x = id.x * ${wide}u;')
    s=replace(s,'let y = id.y;', 'let y = id.y * ${rows}u;')
    s=replace(s,'repeat(2, i => `var a', 'repeat(wide*rows, i => `var a')
    s=replace(s,'repeat(2, j => `{', 'repeat(wide*rows, j => `{')
    if(box)s=replace(s,'k+=3u','k+=9u')
    if(order)s=replace(s,'let base = (k*${out}u+id.z)*${groups}u;',
      'let base=(id.z*9u+k)*${groups}u;')
    const rhs=planes?'w':'w*out'
    const step=planes?'1':'out'
    s=replace(s,'dst[i+${high ? j : j*out}u]',
      'dst[i+${Math.floor(j/wide)*(high?w+2:'+rhs+')+j%wide*(high?1:'+step+')}u]')
    return replace(s,'Math.ceil(w / 16), Math.ceil(h / 8), out',
      'Math.ceil(w/(8*wide)),Math.ceil(h/(8*rows)),out')
  })
}

// Use channel planes for all FP16 links inside the encoder and decoder.
// The final upsampling pass restores the normal interleaved feature layout.
function planes18(source,patches) {
  source=edit(source,'packDynamic','pointwise',s=>{
    assert.equal(s.split('src[base+i]').length,3)
    return s.replaceAll('src[base+i]','src[i*${pixels}u+id.x]')
  })
  source=edit(source,'pointwise','byteRows',s=>
    replace(s,'let p = id.x*${out}u + c;','let p = c*${w*h}u + id.x;'))
  source=edit(source,'decoder','upsample',s=>{
    s=replace(s,'let g = pos % ${groups}u;', 'let g = pos / ${plane}u;')
    s=replace(s,'(pos / ${groups}u) % ${w+2}u', 'pos % ${w+2}u')
    s=replace(s,'pos / ${(w+2)*groups}u', '(pos % ${plane}u) / ${w+2}u')
    assert.equal(s.split('dst[g*${plane}u+pos/${groups}u]').length,3)
    s=s.replaceAll('dst[g*${plane}u+pos/${groups}u]','dst[pos]')
    s=replace(s,'hi[p*${b}u+g-${a}u]', 'hi[(g-${a}u)*${w*h}u+p]')
    for(const row of ['r','t'])for(const col of ['r','t']){
      const p=row+'.y*${w/2}u+'+col+'.x'
      s=replace(s,'lo[('+p+')*${a}u+g]', 'lo[g*${w*h/4}u+'+p+']')
    }
    s=replace(s,'`(y*${w}u+x)*${out}u+id.z`','`id.z*${w*h}u+y*${w}u+x`')
    if(!patches)s=replace(s,'dst[i+${high ? j : j*out}u]', 'dst[i+${j}u]')
    return s
  })
  return edit(source,'upsample','byteHead',s=>{
    for(const [idx,row,col] of [['a','p','p'],['b','p','q'],['d','q','p'],['e','q','q']]) {
      const p=row+'.y*${w}u+'+col+'.x'
      s=replace(s,'let '+idx+' = ('+p+')*${groups}u;', 'let '+idx+' = '+p+';')
      s=replace(s,'src['+idx+'+i]', 'src[i*${w*h}u+'+idx+']')
    }
    return s
  })
}

// Vectorize adjacent samples in a transposed tensor. Keep four vec4i
// accumulators per thread. Coarse shapes can have an odd pixel count.
// Narrow only the affected dispatch if a complete vector would not fit.
function pointBlock18(gpu,buffers,w,h,groups,out,narrow,expand,skip,planes,pad,requested) {
  const count=w*h
  let lanes=requested
  while(count%lanes)lanes/=2
  const channels=requested===4?1:2
  const size=count/lanes
  const type=lanes===1?'u32':'vec'+lanes+'u'
  const vector=narrow&&!pad&&lanes>1
  const store=channel=>`
      {
        let c=j+${channel}u;
        ${vector?`var outWords:${type};`:''}
        ${repeat(lanes,lane=>`{
          let pixel=id.x*${lanes}u+${lane}u;
          let p=${planes?`c*${count}u+pixel`:`pixel*${out}u+c`};
          let value=V(vec4f(v${channel*lanes+lane})*params[${out}u+c] ${expand?'*scales[pixel]':''}+params[c]);
          ${narrow?`${vector?`outWords[${lane}u]`:pad?
            `dst[c*${(w+4)*(h+4)}u+(pixel/${w}u+2u)*${w+4}u+pixel%${w}u+2u]`:
            `dst[c*${count}u+pixel]`}=pack4xU8(vec4u(round(vec4f(clamp(value,V(0),V(6)))*42.5)));`:
            `dst[p]=${expand?'clamp(value,V(0),V(6))':skip?'value+residual[p]':'value'};`}
        }`)}
        ${vector?`dst[c*${size}u+id.x]=outWords;`:''}
      }`
  return kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<${type}>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<${narrow?vector?type:'u32':'V'}>;
    ${expand?'@group(0) @binding(4) var<storage,read> scales:array<f32>;':''}
    ${skip?'@group(0) @binding(4) var<storage,read> residual:array<V>;':''}
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x>=${size}u) {return;}
      let j=id.y*${channels}u;
      ${repeat(lanes*channels,i=>`var v${i}=vec4i(0);`)}
      for(var k=0u;k<${groups}u;k++){
        let inputs=src[k*${size}u+id.x];
        ${repeat(channels,c=>`{
          let m=weights[(j+${c}u)*${groups}u+k];
          ${repeat(lanes,i=>`v${c*lanes+i}+=${dot(lanes===1?'inputs':`inputs[${i}u]`)};`)}
        }`)}
      }
      ${repeat(channels,store)}
    }`,buffers,Math.ceil(size/64),out/channels)
}

function points18(source,planes,pad,lanes) {
  source=edit(source,'pointwise','byteRows',s=>{
    const i=s.indexOf('  const run = kernel(gpu,')
    const j=s.indexOf('  return operation(gpu, output, run, packed.run)')
    assert.ok(i>0 && j>i)
    return s.slice(0,i)+
      `  const run = pointBlock18(gpu,buffers,w,h,groups,out,narrow,expand,skip,${planes},${pad},${lanes})\n`+s.slice(j)
  })
  return pointBlock18.toString()+'\n'+source
}

// Explicit 4 by 4 byte transpose. First interleave alternate bytes from
// adjacent words, then assemble the low and high halfwords. Keep the
// signed zero shift in exactly the same position as the original gather.
function swizzle18(source) {
  return replace(source,
    '${repeat(4, j => `v[${j}] += dot4I8Packed(pack4xU8((t >> vec4u(${8*j}u)) & vec4u(255u)) ^ 0x80808080u, m[${j}]);`)}',
    `let ev=(t.xz&vec2u(0x00ff00ffu)) | ((t.yw&vec2u(0x00ff00ffu))<<vec2u(8u));
        let od=((t.xz&vec2u(0xff00ff00u))>>vec2u(8u)) | (t.yw&vec2u(0xff00ff00u));
        let rows18=vec4u((ev.x&65535u)|(ev.y<<16u),(od.x&65535u)|(od.y<<16u),
          (ev.x>>16u)|(ev.y&0xffff0000u),(od.x>>16u)|(od.y&0xffff0000u))^vec4u(0x80808080u);
        \${repeat(4,j=>\`v[\${j}] += dot4I8Packed(rows18[\${j}], m[\${j}]);\`)}`)
}

// Cache each camera color once per extended tile and explicitly zero the
// out-of-image positions. Both operands use the same workgroup index.
function rgbTile18(source) {
  return edit(source,'head','installIntegerKernels',s=>{
    s=replace(s,'var<workgroup> tile:array<vec2h,324>;',
      'var<workgroup> tile:array<vec2h,324>;\n    var<workgroup> colors18:array<V,324>;')
    s=replace(s,'tile[i]=vec2h(.75*lo+.25*hi);',
      `tile[i]=vec2h(.75*lo+.25*hi);
          colors18[i]=rgb[xy.y*\${w}u+xy.x];
        } else {
          tile[i]=vec2h(0);
          colors18[i]=V(0);`)
    const i=s.indexOf('        let x = id.x +')
    const j=s.indexOf('      }`)}',i)
    assert.ok(i>0 && j>i)
    return s.slice(0,i)+`        let at=(local.y+\${Math.floor(i/3)}u)*18u+local.x+\${i%3}u;
        v+=dot(weights[\${i}].xy,tile[at]);
        v+=dot(weights[\${i+9}].xyz,colors18[at].xyz);
`+s.slice(j)
  })
}

// Load two adjacent FP16 feature groups at once. Each paired read covers
// 16 bytes of source and 8 bytes of packed activation in the shared tile.
function tilePair18(source,bank) {
  return edit(source,'byteHead','head',s=>{
    s=replace(s,'src:array<V>;', 'src:array<mat2x4h>;')
    s=replace(s,'weights:array<vec2u>;', 'weights:array<vec4u>;')
    s=replace(s,'feature:array<u32,2592>', 'feature:array<vec2u,1296>')
    s=replace(s,'i<2592u','i<1296u')
    s=replace(s,'i/8u%18u,i/144u','i/4u%18u,i/72u')
    s=replace(s,'var word=0x80808080u;', 'var word=vec2u(0x80808080u);')
    assert.equal(s.split('*8u+i%8u;').length,5)
    s=s.replaceAll('*8u+i%8u;','*4u+i%4u;')
    const i=s.indexOf('          let lo=.75*vec4f(src[a])')
    const j=s.indexOf('        }\n        feature[',i)
    assert.ok(i>0 && j>i)
    s=s.slice(0,i)+`          let f0=src[a]; let f1=src[b]; let f2=src[d]; let f3=src[e];
          \${repeat(2,j=>\`{
            let lo=.75*vec4f(f0[\${j}])+.25*vec4f(f1[\${j}]);
            let hi=.75*vec4f(f2[\${j}])+.25*vec4f(f3[\${j}]);
            word[\${j}]=pack4xI8(vec4i(round(vec4f(V(.75*lo+.25*hi))*42.5))-vec4i(128));
          }\`)}
`+s.slice(j)
    if(bank)s=replace(s,'feature[(i%8u)*324u+i/8u]','feature[(i%4u)*324u+i/4u]')
    else s=replace(s,'+local.x+k%3u)*8u;', '+local.x+k%3u)*4u;')
    s=replace(s,'j<8u;', 'j<4u;')
    s=replace(s,'weights[8u*k+j]', 'weights[4u*k+j]')
    return replace(s,'v += vec2i(dot4I8Packed(a,m.x),dot4I8Packed(a,m.y));',
      `v += vec2i(dot4I8Packed(a.x,m.x),dot4I8Packed(a.x,m.y));
          v += vec2i(dot4I8Packed(a.y,m.z),dot4I8Packed(a.y,m.w));`)
  })
}

// Recompute a one-pixel halo of stem activations in each workgroup. The
// original 3 × 3 stride-two input has no top or left padding on even grids.
// The second 3 × 3 convolution uses a symmetric one-pixel halo.
function stemFold18(gpu,x,spatial,side,stride,cols,reuse) {
  const {w,h}=x,{input,stem}=x.fold18
  check(side===3 && stride===1 && x.c===32 && input.c===4 &&
    input.w===2*w && input.h===2*h && stem.weights.length===1152 && stem.bias.length===32)
  const count=w*h*8
  const output={w,h,c:x.c,packed:true,
    buffer:reuse?transient18(gpu,'depthwise',count):storage(gpu,count)}
  const args=[input.buffer,...[stem.weights,stem.bias,spatial.weights,spatial.bias].map(a=>gpu.upload(a).buffer),output.buffer]
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> stemW:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> stemB:array<V>;
    @group(0) @binding(3) var<storage,read> spatialW:array<V>;
    @group(0) @binding(4) var<storage,read> spatialB:array<V>;
    @group(0) @binding(5) var<storage,read_write> dst:array<u32>;
    var<workgroup> stemTile:array<mat2x4h,324>;
    @compute @workgroup_size(16,16)
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) lane:vec3u) {
      let g=id.z*2u;
      for(var i=lane.y*16u+lane.x;i<324u;i+=256u) {
        let p=id.xy-lane.xy+vec2u(i%18u,i/18u)-vec2u(1u);
        var a=V(0);
        var b=V(0);
        if (p.x<${w}u && p.y<${h}u) {
          a=stemB[g];
          b=stemB[g+1u];
          let at=(p.y*${2*w}u+p.x)*2u;
          ${repeat(9,k=>{
            const dx=k%3,dy=Math.floor(k/3)
            const edge=[dx===2&&`p.x+1u<${w}u`,dy===2&&`p.y+1u<${h}u`].filter(Boolean)
            return `${edge.length?'if ('+edge.join(' && ')+') ':''}{
              let pixel=src[at+${dy*2*w+dx}u];
              a+=stemW[g+${k*8}u]*pixel;
              b+=stemW[g+${k*8+1}u]*pixel;
            }`
          })}
        }
        stemTile[i]=mat2x4h(clamp(a,V(0),V(6)),clamp(b,V(0),V(6)));
      }
      workgroupBarrier();
      if (id.x>=${w}u || id.y>=${h}u){return;}
      var v0=spatialB[g];
      var v1=spatialB[g+1u];
      ${repeat(9,k=>`{
        let t=stemTile[(lane.y+${Math.floor(k/3)}u)*18u+lane.x+${k%3}u];
        v0+=t[0]*spatialW[g+${k*8}u];
        v1+=t[1]*spatialW[g+${k*8+1}u];
      }`)}
      let pixelIndex=id.y*${w}u+id.x;
      let position=${cols?`g*${w*h}u+pixelIndex`:'pixelIndex*8u+g'};
      ${repeat(2,i=>`dst[position+${cols?i*w*h:i}u]=pack4xI8(vec4i(round(vec4f(clamp(v${i},V(0),V(6)))*42.5))-vec4i(128));`)}
    }`,args,Math.ceil(w/16),Math.ceil(h/16),4)
  return operation(gpu,output,run)
}

function fold18(source,cols,reuse) {
  source=replace(source,'ops.Conv2d = (x, layer, cfg) => {',`ops.Conv2d = (x, layer, cfg) => {
    if (cfg.kernel===3 && cfg.stride===2 && cfg.padding==='same' && cfg.activation==='relu6') {
      check(x.c===4 && cfg.outChannels===32 && x.w%2===0 && x.h%2===0)
      return skip({w:x.w/2,h:x.h/2,c:32,fold18:{input:x,stem:layer}})
    }`)
  source=replace(source,'if (x.bytes) return byteDepthwise',
    `if (x.fold18) return stemFold18(gpu,x,layer,side,stride,${cols},${reuse})
  if (x.bytes) return byteDepthwise`)
  return stemFold18.toString()+'\n'+source
}

// When the production file changes after the trial, reconstruct the reference
// graph by reading the same revision rather than silently retiming the update.
async function baseline18() {
  const url=new URL('../../longpipe-integer.js',import.meta.url)
  const current=await readFile(url,'utf8')
  const {createHash}=await import('node:crypto')
  if(createHash('sha256').update(current.replaceAll('\r\n','\n')).digest('hex')===
    '26e11b94ee2b3540812a255a1e4eaf3dbb94a2e8f9d51eb650e0b33da85e0972')return current.replaceAll('\r\n','\n')
  const {execFileSync}=await import('node:child_process')
  return execFileSync('git',['show','d2fe3e15ae9ef8bf727f8880fbcb752b5585af30:meet/longpipe-integer.js'],
    {cwd:fileURLToPath(new URL('../../',import.meta.url)),encoding:'utf8'})
}

// Install only in the opt-in graph diagnostic. During a profile each
// dispatch gets its own compute pass, including the preparation stages.
// Ordinary timing and image comparisons still use the original single pass.
function dispatchProfile18(gpu,api=globalThis) {
  const {GPUBufferUsage,GPUMapMode}=api
  const {device}=gpu
  if(!device.features.has('timestamp-query'))throw Error('No device timestamp support')
  const count=1024,frames=8
  const querySet=device.createQuerySet({type:'timestamp',count})
  const resolve=device.createBuffer({size:count*8,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC})
  const readable=device.createBuffer({size:count*8,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ})
  const records=[],labels=[]
  let active=false,stage,shape,index=0
  const group=(name,x,cfg)=>{
    if(name==='Conv2d')return cfg.kernel===3?cfg.stride===2?'stem':'decoderB':cfg.activation==='relu6'?'expand':'projection'
    if(name==='DepthwiseConv2d')return x.bytes?'depthwise'+cfg.kernel:'stemSpatial'
    return ({DownAdapter:'adapter',ConcatConv2d:'decoderA',ProjResidual:'projection',
      UpsampleConv1x1:'upsample',ConvExpand:'feature',UpFinal:'rgb'})[name]??name
  }
  for(const [name,build] of Object.entries(gpu.ops)){
    gpu.ops[name]=(...args)=>{
      const op=build(...args)
      if(!op?.run || !op.output)return op
      const x=args[0],y=op.output
      const kind=group(name,x,args.at(-1))
      const dims=`${x.w}x${x.h}x${x.c}/${y.w}x${y.h}x${y.c}`
      const run=op.run.bind(op)
      op.run=()=>{
        if(!active)return run()
        stage=kind
        shape=dims
        run()
        stage=undefined
      }
      return op
    }
  }
  const pass=gpu.computePass
  gpu.computePass=function(prep) {
    if(!active)return pass.call(this)
    if(!stage || index*2>=count)throw Error('Unexpected dispatch or profile overrun')
    const role=prep==='prepare18'?stage==='decoderA'?'packDecoder':'packDynamic':stage
    const encoder=this.batchEncoder(),first=index*2
    const key=role+' '+shape
    if(labels[index] && labels[index]!==key)throw Error('Dispatch order changed')
    labels[index++]=key
    return this.batchState.pass=encoder.beginComputePass({timestampWrites:{querySet,
      beginningOfPassWriteIndex:first,endOfPassWriteIndex:first+1}})
  }
  const stats=values=>{
    const round=v=>+v.toFixed(5)
    const x=values.slice().sort((a,b)=>a-b)
    return {mean:round(x.reduce((s,t)=>s+t,0)/x.length),
      median:round(.5*(x[(x.length-1)>>1]+x[x.length>>1])),p90:round(x[Math.ceil(.9*x.length)-1])}
  }
  return {
    async measure(model,record) {
      index=0
      active=true
      for(let i=0;i<frames;i++)model.run()
      active=false
      if(index!==labels.length||index<frames||index%frames)throw Error('Missing dispatches')
      const cmd=device.createCommandEncoder(),bytes=index*16
      cmd.resolveQuerySet(querySet,0,index*2,resolve,0)
      cmd.copyBufferToBuffer(resolve,0,readable,0,bytes)
      device.queue.submit([cmd.finish()])
      await readable.mapAsync(GPUMapMode.READ,0,bytes)
      try {
        const stamps=new BigUint64Array(readable.getMappedRange(0,bytes))
        const values=Array(index/frames).fill(0)
        for(let i=0;i<index;i++){
          const at=i%values.length,ns=stamps[2*i+1]-stamps[2*i]
          if(ns<0n||labels[i]!==labels[at])throw Error('Invalid timestamp order')
          values[at]+=Number(ns)/frames/1e6
        }
        if(!values.some(x=>x>0))throw Error('Missing timestamp results')
        if(record)records.push(values)
      } finally {readable.unmap()}
    },
    result() {
      const sequence=labels.slice(0,index/frames)
      const names=sequence.map(key=>key.split(' ')[0])
      const sum=key=>stats(records.map(row=>row.reduce((s,v,i)=>!key||names[i]===key?s+v:s,0)))
      const stages=Object.fromEntries([...new Set(names)].map(key=>[key,sum(key)]))
      const layers=sequence.map((key,i)=>[key,stats(records.map(row=>row[i])).mean])
      querySet.destroy()
      resolve.destroy()
      readable.destroy()
      return {frames:frames*records.length,passes:sequence.length,total:sum(),stages,layers}
    }
  }
}

function profileGraph18(code) {
  code=replace(code,"requiredFeatures:['shader-f16']","requiredFeatures:['shader-f16','timestamp-query']")
  code=replace(code,'const original=await baseline18()',
    `const original=(await baseline18()).replace('const pass = gpu.computePass()\\n    prepare?.(pass)\\n    run(pass)',
      "if(prepare)prepare(gpu.computePass('prepare18'))\\n    run(gpu.computePass())")
    assert.ok(original.includes("computePass('prepare18')"))`)
  code=replace(code,'const cfg=lib.TIER_CONFIG.small',dispatchProfile18.toString()+'\n    const cfg=lib.TIER_CONFIG.small')
  code=replace(code,'const model=new lib.TierModel','const profiler=modes.includes(name)?dispatchProfile18(gpu):null\n      const model=new lib.TierModel')
  code=replace(code,'trials.push({name,gpu,model,times:[]})','trials.push({name,gpu,model,profiler,times:[]})')
  return replace(code,'if(errors.length)throw Error',`for(let i=-1;i<rounds;i++) {
      for(const trial of (i%2?[...trials].reverse():trials))await trial.profiler.measure(trial.model,i>=0)
    }
    for(const {name,profiler} of trials)console.log(JSON.stringify({profile18:name,...profiler.result()}))
    if(errors.length)throw Error`)
}

// Share the beta 16 readback, scoring, order reversal and timing protocol.
// Compare every candidate against the unmodified beta 17 graph.
async function graph18() {
  const entry=new URL('./kernels16-run.mjs',import.meta.url)
  const modes=(process.env.MODES || 'int,plan18,slide18,plan18+slide18,pair18,cols18,join18,cols18+join18,bank18').split(',')
  assert.ok(modes.length && modes[0]==='int','Use int as the first control')
  process.env.MODES=modes.join(',')
  let code=await readFile(entry,'utf8')
  // A distinct module instance avoids waiting on the CLI's own top-level await.
  code=replace(code,"import { variant, beta15Integer } from './kernels16.mjs'",
    `import {kernel18 as variant,baseline18} from '${import.meta.url}#trial'`)
  code=replace(code,'const original=beta15Integer()','const original=await baseline18()')
  code=replace(code,"if(name==='int')baseline[i]=y","if(name==='int')baseline[i]=y.slice()")
  if(process.env.KERNEL18_PROFILE==='1')code=profileGraph18(code)
  code=code.replaceAll('import.meta.url',JSON.stringify(entry.href))
  await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
}

function kernel18(source,flags) {
  if(flags==='release18')return readFileSync(new URL('../../longpipe-integer.js',import.meta.url),'utf8')
  const modes=typeof flags==='string'?flags.split('+'):flags
  assert.ok(modes.length && modes.length===new Set(modes).size,'Duplicate or missing kernel modes')
  if(modes.length===1 && modes[0]==='int')return source
  for(const name of modes)assert.ok(kernelModes18.includes(name),'Unknown kernel mode '+name)
  const pick=key=>modes.includes(key)
  const vector=pick('pair18')
  assert.ok(!vector || !(pick('plan18') || pick('slide18')),'pair18 includes plan18 and slide18')
  if(vector || pick('plan18') || pick('slide18'))source=decoder18(source,pick('plan18')||vector,pick('slide18')||vector,vector)
  if(pick('bank18'))source=banks18(source)
  if(pick('cols18'))source=columns18(source)
  if(pick('join18'))source=joined18(source,pick('cols18'))
  if(pick('pad18'))source=padding18(source,pick('cols18'))
  if(pick('reuse18'))source=reuse18(source,pick('pad18'),pick('join18'))
  const patches=pick('quart18')||pick('box18')||pick('order18')
  const points=pick('duo18')||pick('line18'),planes=pick('planes18')
  assert.ok(!patches || vector,'Decoder patches require pair18')
  assert.ok(!planes || vector || pick('plan18'),'FP16 planes require plan18 or pair18')
  assert.ok(!points && !planes || pick('cols18') && !pick('join18'),'Pointwise variants require cols18 without join18')
  assert.ok(!(pick('quart18')&&pick('box18')) && !(pick('duo18')&&pick('line18')),'Incompatible tile widths')
  if(patches)source=patches18(source,pick('quart18'),pick('box18'),pick('order18'),planes)
  if(planes)source=planes18(source,patches)
  if(points)source=points18(source,planes,pick('pad18'),pick('duo18')?2:4)
  if(pick('swizzle18'))source=swizzle18(source)
  if(pick('rgbTile18'))source=rgbTile18(source)
  if(pick('tilePair18'))source=tilePair18(source,pick('bank18'))
  if(pick('stemFold18'))source=fold18(source,pick('cols18'),pick('reuse18'))
  return source
}

export {kernel18,baseline18,graph18,dispatchProfile18}

if(!new URL(import.meta.url).hash && process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  assert.deepEqual(process.argv.slice(2),['--graph'])
  await graph18()
}
