// Experimental adapters for the pinned Longpipe GLSL programs. No vendor
// files, tensor dimensions or public camera settings change.
function check(value,where) {
  if(!value)throw Error('Unexpected WebGL graph at '+where)
}
function edit(source,re,value,count=1) {
  let hits=0
  const out=source.replace(re,(...args)=>{hits++;return typeof value==='function'?value(...args):value})
  check(hits===count,String(re))
  return out
}

// Replace (x * groups + group) with (group * width + x). Only the
// transient texture changes. Fragment centers are at half pixels and
// texture widths are bounded, so the reciprocal cannot cross a boundary.
function planes(source,op) {
  const {w,texW}=op.output
  check(Number.isInteger(w)&&w>0&&texW<=65536,'plane width')
  return edit(source,/int x_out\s*=[^;]+;\s*(?:int y_out\s*=[^;]+;\s*)?int ([oc]_group)\s*=[^;]+;/g,
    (_,group)=>`int ${group}=int(gl_FragCoord.x*(1.0/${w}.0));
    int x_out=int(gl_FragCoord.x)-${group}*${w};
    int y_out=int(gl_FragCoord.y);`)
}

// Clamp each plane separately, including the first and last half texels.
// The sampler on texture unit zero uses linear filtering.
function sample(x,y,group,w='u_in_w',h='u_in_h',outW='u_out_w',outH='u_out_h') {
  return `textureLod(u_input,(vec2(float(${group}*${w}),0.)+
    clamp((vec2(${x},${y})+.5)*(vec2(${w},${h})/vec2(${outW},${outH})),
      vec2(.5),vec2(${w},${h})-.5))/vec2(textureSize(u_input,0)),0.)`
}

function readPlanes(source,key,input,linear,folded) {
  switch(key) {
    case 'Conv2d': return edit(source,/in_x \* u_in_c_groups \+ i/g,'i*u_in_w+in_x')
    case 'DepthwiseConv2d': return edit(source,/in_x \* u_c_groups \+ c_group/g,'c_group*u_in_w+in_x')
    case 'ProjResidual': return edit(source,/x_out \* u_in_c_groups \+ i/g,'i*'+input.w+'+x_out')
    case 'ConcatConv2d': return edit(source,/in_x \* A \+ i/g,'i*u_w+in_x')
    case 'BilinearUpsample':
      if(linear)return edit(source,/float scale_x[^]*?fragColor = mix[^;]+;/g,
        'fragColor='+sample('x_out','y_out','c_group')+';')
      return edit(source,/(x[01]) \* u_c_groups \+ c_group/g,(_,x)=>'c_group*u_in_w+'+x,4)
    case 'UpsampleConv1x1':
      if(linear)return edit(source,/vec4 v00 = [^]*?vec4 sampled = [^;]+;/g,
        'vec4 sampled='+sample('x_out','y_out','i')+';')
      return edit(source,/(x[01]) \* u_in_c_groups \+ i/g,(_,x)=>'i*u_in_w+'+x,4)
    case 'ConvExpand':
      if(folded)return edit(source,/texelFetch\(u_input, ivec2\(ix \* u_in_groups \+ ig, iy\), 0\)/g,
        sample('ix','iy','ig',folded.w,folded.h,'u_w','u_h'))
      return edit(source,/ix \* u_in_groups \+ ig/g,'ig*u_w+ix')
    default: throw Error('Missing WebGL plane reader '+key)
  }
}

// Lay out the four columns of each matrix vertically. Neighboring
// invocations reading adjacent output groups then fetch adjacent texels.
export function transpose18(weights,width,height) {
  check(weights instanceof Uint16Array && weights.length===width*height*4,'matrix shape')
  const data=new Uint16Array(weights.length)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
    const a=4*(y*width+x),b=4*(x*height+y)
    for(let k=0;k<4;k++) data[b+k]=weights[a+k]
  }
  return data
}

function transpose(source,op,params,key) {
  const gl=op.backend.gl,{internalFormat,format,type}=op.backend.textureFormat
  const width=op.inputs[0].c+(key==='ConcatConv2d'?op.inputs[1].c:0)
  const k=key==='ConcatConv2d'?3:op.uniformInts.u_kernel_w??1
  const height=op.output.c/4*k*k
  const data=transpose18(params.weights,width,height)
  gl.bindTexture(gl.TEXTURE_2D,op.samplers.find(s=>s.name==='u_weights').texture)
  gl.texImage2D(gl.TEXTURE_2D,0,internalFormat,height,width,0,format,type,data)
  return edit(source,/ivec2\((base(?: \+ [123])?),\s*(w_row|o_group)\)/g,(_,x,y)=>'ivec2('+y+','+x+')',4)
}

// Keep the original tap order. The two ranges no longer need a sampler
// selection for every group in the decoder's innermost loop.
function split(source) {
  return edit(source,/for \(int i = 0; i < I; i\+\+\) \{\s*vec4 in_val = \(i < A\)\s*\? (texelFetch\(u_a[^;]+?\))\s*: (texelFetch\(u_b[^;]+?\));([^]*?result \+= w \* in_val;)\s*}/g,
    (_,a,b,body)=>`for(int i=0;i<A;i++){vec4 in_val=${a};${body}}
            for(int i=A;i<I;i++){vec4 in_val=${b};${body}}`)
}

// A 1 × 1 pointwise projection with the same shape cannot leave the image.
// Keep activation and residual math unchanged.
function pointwise(source,key,op,plane) {
  if(!plane) {
    const groups=op.output.c/4
    check(groups>0 && op.output.texW<=65536,'pointwise width')
    source=edit(source,/fx \/ u_out_c_groups/g,`int(gl_FragCoord.x*(1.0/${groups}.0))`)
  }
  if(key==='ProjResidual')return source
  const u=op.uniformInts
  check(u.u_kernel_h===1&&u.u_kernel_w===1&&u.u_stride===1&&!u.u_pad_top&&!u.u_pad_left,'pointwise padding')
  return edit(source,/for \(int ky = 0;[^]*?(for \(int i = 0; i < u_in_c_groups; i\+\+\) \{[^]*?result \+= w \* in_val;\s*})\s*}\s*}/g,
    (_,loop)=>'int in_x=x_out,in_y=y_out,w_row=o_group;\n    '+loop)
}

// Two RGBA32UI texels hold the same sixteen binary16 values as four
// RGBA16F texels. The shader still multiplies and accumulates in highp.
export function pairs18(values) {
  check(values instanceof Uint16Array && values.length%16===0,'paired matrix')
  const words=new Uint32Array(values.length/2)
  for(let i=0;i<words.length;i++)words[i]=values[i*2]|values[i*2+1]<<16
  return words
}
function paired(source,op,params,width) {
  const gl=op.backend.gl
  const data=pairs18(params.weights)
  gl.bindTexture(gl.TEXTURE_2D,op.samplers.find(s=>s.name==='u_weights').texture)
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32UI,width/2,data.length/(2*width),0,gl.RGBA_INTEGER,gl.UNSIGNED_INT,data)
  source=edit(source,'uniform sampler2D u_weights;','uniform highp usampler2D u_weights;')
  const columns=name=>['xy','zw'].map(pair=>
    `vec4(unpackHalf2x16(${name}.${pair[0]}),unpackHalf2x16(${name}.${pair[1]}))`).join(',')
  return edit(source,/int base = i \* 4;\s*mat4 w = mat4\(\s*texelFetch\(u_weights, ivec2\(base,\s*(w_row|o_group)\)[^]*?\);/g,
    (_,row)=>`uvec4 p18=texelFetch(u_weights,ivec2(i*2,${row}),0);
        uvec4 q18=texelFetch(u_weights,ivec2(i*2+1,${row}),0);
        mat4 w=mat4(${columns('p18')},${columns('q18')});`)
}

function uniformBank(op,uniforms,name,values) {
  const slot=op.samplers.find(s=>s.name===name)
  uniforms.push([name+'18[0]',values])
  op.backend.gl.deleteTexture(slot.texture)
  op.samplers=op.samplers.filter(s=>s!==slot)
}

function table(source,op,params,width,uniforms,coefficients) {
  const n=params.weights.length
  uniformBank(op,uniforms,'u_weights',coefficients(params.weights,n))
  source=edit(source,'uniform sampler2D u_weights;',`uniform vec4 u_weights18[${n/4}];`)
  return edit(source,/texelFetch\(u_weights, ivec2\((base(?: \+ [123])?),\s*(w_row|o_group)\), 0\)/g,
    (_,x,y)=>`u_weights18[${y}*${width}+${x}]`,4)
}

// Each tap already contains a complete RGBA vector. Load it once. In
// the uniform trial, upload those same FP16 values as exact FP32 values.
function vectors(source,key,op,args,uniforms,coefficients) {
  function bank(name,params,n) {
    if(!uniforms)return i=>`texelFetch(${name},ivec2(${i},0),0)`
    uniformBank(op,uniforms,name,coefficients(params.weights,n*4))
    source=edit(source,'uniform sampler2D '+name+';',`uniform vec4 ${name}18[${n}];`)
    return i=>`${name}18[${i}]`
  }
  if(key==='DownAdapter') {
    const down=bank('u_down_w',args[1],36),adapt=bank('u_adapt_w',args[2],4)
    const mul=(get,v,offset='')=>Array.from('xyzw',(c,j)=>get(offset+j)+'*'+v+'.'+c).join('+')
    source=edit(source,/int m = kpos[^]*?d\.w \+=[^;]+;/g,'d+='+mul(down,'v','kpos*4+')+';')
    source=edit(source,/vec4 a;\s*a\.x = awf[^]*?a\.z = awf[^;]+;/g,'vec4 a='+mul(adapt,'d')+'+ab;')
  } else {
    const get=bank('u_weights',args[1],18*op.uniformInts.u_in_groups)
    source=edit(source,/int base = \(kpos[^]*?result\.y \+=[^;]+;/g,`int base=(kpos*u_in_groups+ig)*2;
                vec4 left18=${get('base')},right18=${get('base+1')};
                result+=left18.xy*v.x+left18.zw*v.y+right18.xy*v.z+right18.zw*v.w;`)
  }
  return edit(source,/float [ad]?wf\(int i\) [^\n]+/g,'',key==='DownAdapter'?2:1)
}

function wrap(op,gl,uniforms,sampler,stage) {
  const draw=op.run.bind(op)
  let configured
  op.run=()=>{
    if(stage)globalThis.trace18.mark(stage)
    if(uniforms && configured!==op.program) {
      gl.useProgram(op.program)
      for(const [name,values] of uniforms) {
        const slot=gl.getUniformLocation(op.program,name)
        check(slot,name)
        gl.uniform4fv(slot,values)
      }
      configured=op.program
    }
    if(sampler)gl.bindSampler(0,sampler)
    try {draw()} finally {if(sampler)gl.bindSampler(0,null)}
  }
}

export function rewrite18(ops,gpu,weights,sampler,coefficients,modes) {
  const has=k=>modes.includes('gl'+k+'18')
  const fold=has('Fold'),linear=fold||has('Linear'),decoder=linear||has('Decoder')
  const vector=has('Uniform')||has('Vector'),trace=has('Trace')
  const {gl}=gpu
  const maxTable=has('Table')?Math.min(1024,gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS)-32):0
  const marked=new Set(),retire=[],hits=new Set()
  let decoding=false,features,deferred
  function mode(k) {hits.add('gl'+k+'18');return has(k)}
  for(const key of ['Conv2d','DepthwiseConv2d','ProjResidual','ConcatConv2d','DownAdapter',
    'UpsampleConv1x1','BilinearUpsample','ConvExpand','CatConv6to2','UpFinal']) {
    const make=ops[key]
    ops[key]=(...args)=>{
      const [x,p,c]=args
      if(fold && key==='BilinearUpsample' && x===features) {
        mode('Fold')
        check(marked.has(x)&&!deferred,'feature resize')
        deferred=x
        // Preserve the logical dimensions used by the next convolution.
        // Its sampler reads the smaller texture directly.
        const output={...x,h:p.outH,w:p.outW}
        marked.add(output)
        return {output,run(){}}
      }
      const op=make(...args)
      if(!op.shader) {
        if(trace && (key==='UpFinal'||key==='CatConv6to2'))wrap(op,gl,null,null,'glHead')
        if(trace && (key==='DownAdapter'||key==='ConvExpand'))wrap(op,gl,null,null,'gl'+key)
        return op
      }
      if(p===weights.base.bottleneck)decoding=true
      const projection=key==='ProjResidual'
      const inner=key==='DepthwiseConv2d'||(key==='Conv2d'&&c.kernel===1&&c.activation==='relu6'&&!decoding)
      const plane=decoding?decoder && key!=='ConvExpand':inner?mode('Inner'):mode('Outer')&&op.output.c>4
      if(decoding)mode('Decoder')
      if(key==='UpsampleConv1x1')features=op.output
      if(projection)check(marked.has(p)===plane,'residual skip')
      const filtered=linear&&(key==='BilinearUpsample'||key==='UpsampleConv1x1'||(fold&&key==='ConvExpand'))
      if(filtered){mode('Linear');check(marked.has(x),'filtered input')}
      let source=op.shader
      if(plane) {
        source=planes(source,op)
        marked.add(op.output)
      }
      if(marked.has(x))source=readPlanes(source,key,x,linear,deferred)
      if(key==='ConcatConv2d' && marked.has(p))source=edit(source,/in_x \* B \+ \(i - A\)/g,'(i-A)*u_w+in_x')
      let uniforms
      if((projection||key==='Conv2d'&&c.kernel===1)&&mode('Point'))source=pointwise(source,key,op,plane)
      if(['Conv2d','ConcatConv2d','ProjResidual','UpsampleConv1x1'].includes(key)) {
        const params=projection||key==='ConcatConv2d'?c:p
        const width=x.c+(key==='ConcatConv2d'?p.c:0)
        if(mode('Kernel'))source=transpose(source,op,params,key)
        if(mode('Pair'))source=paired(source,op,params,width)
        if(params.weights.length/4<=maxTable&&mode('Table')) {
          uniforms=[]
          source=table(source,op,params,width,uniforms,coefficients)
        }
      }
      if(key==='ConcatConv2d'&&mode('Split'))source=split(source)
      if(vector && (key==='DownAdapter'||key==='ConvExpand')) {
        mode('Vector')
        if(mode('Uniform'))uniforms=[]
        source=vectors(source,key,op,args,uniforms,coefficients)
      }
      if(source!==op.shader) {
        retire.push(op.program)
        op.shader=source
        op.defaultSetup()
      }
      if(trace||filtered||uniforms) {
        const stage=key==='Conv2d'?(decoding?'Decode':inner?'Expand':c.kernel===1?'Project':'Stem')
          :projection?'Project':key
        wrap(op,gl,uniforms,filtered?sampler:null,trace?'gl'+stage:null)
      }
      return op
    }
  }
  return ()=>{
    // The construction adapter validates all links, including the originals,
    // before any program is discarded or the first frame is submitted.
    for(const program of retire)gl.deleteProgram(program)
    retire.length=0
    marked.clear()
    if(trace)mode('Trace')
    for(const flag of modes)check(hits.has(flag),flag)
    if(fold)check(deferred,'deferred feature')
  }
}
