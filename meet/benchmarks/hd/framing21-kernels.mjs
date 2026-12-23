// Local build helper for the small YuNet experiment. Emit straight-line
// WebAssembly SIMD inside each short convolution, without a graph runtime.
// All pointers are byte offsets into the worker's own linear memory.
const times = (n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('\n')
const arg = x=>typeof x==='number' ? '(i32.const '+x+')' :
  x.startsWith('(') ? x : '(local.get $'+x+')'
const op = (name,...args)=>'('+name+' '+args.map(arg).join(' ')+')'
const add = (...args)=>args.reduce((a,b)=>op('i32.add',a,b))
const mul = (a,b)=>op('i32.mul',a,b)
const set = (key,value)=>'(local.set $'+key+' '+arg(value)+')'
const inc = (key,value)=>set(key,add(key,value))
const load = (p,offset=0)=>'(v128.load offset='+offset+' '+arg(p)+')'
const store = (p,v,offset=0)=>'(v128.store offset='+offset+' '+arg(p)+' '+arg(v)+')'
const splat = (p,offset=0)=>'(v128.load32_splat offset='+offset+' '+arg(p)+')'
const vector = (p,offset)=>op('f32x4.splat',op('f32.convert_i32_u',
  '(i32.load8_u offset='+offset+' '+arg(p)+')'))
const plus = (a,b)=>op('f32x4.add',a,b)
const maximum = (a,b)=>op('f32x4.pmax',a,b)
const relu = v=>maximum(v,'(v128.const i32x4 0 0 0 0)')
const mac = (out,value,weight,fused)=>set(out,fused ? op('f32x4.relaxed_madd',value,weight,out) :
  plus(out,op('f32x4.mul',value,weight)))
const clear = (dest,size)=>op('memory.fill',dest,0,size)
const integers = names=>names.split(' ').map(k=>'(local $'+k+' i32)').join(' ')
const vectors = names=>names.map(k=>'(local $'+k+' v128)').join(' ')
const names = (n,start='s')=>Array.from({length:n},(_,i)=>start+i)
const loop = (counter,end,step,contents)=>[
  set(counter,0),'(loop $L'+counter,contents,inc(counter,step),
  '(br_if $L'+counter+' '+op('i32.lt_u',counter,end)+'))'
].join('\n')
const fn = (name,params,body)=>'(func (export "'+name+'") '+
  params.split(' ').map(k=>'(param $'+k+' i32)').join(' ')+'\n'+body.join('\n')+'\n)'

// The first 3 × 3 kernel consumes padded RGBA bytes in BGR weight order.
// One converted camera sample supplies all sixteen channels.
function stem(fused) {
  return fn('stem','src dst w h weights',[
    integers('x y stride p'),vectors([...names(4),'v']),
    set('stride',mul(add(mul('w',2),2),4)),
    loop('y','h',1,[
      set('p','src'),
      loop('x','w',1,[
        times(4,j=>set('s'+j,load('weights',j*16))),
        times(3,row=>times(3,col=>times(3,c=>[
          set('v',vector(add('p',mul('stride',row)),4*col+(2-c))),
          times(4,j=>mac('s'+j,'v',load('weights',64*(1+row*9+col*3+c)+16*j),fused))
        ].join('\n')))),
        times(4,j=>store('dst',relu('s'+j),j*16)),
        inc('p',8),inc('dst',64)
      ].join('\n')),
      inc('src',mul('stride',2))
    ].join('\n'))
  ])
}

// Two consecutive features share a single 32-bit broadcast. The scale
// of 2,048 gives a signed range just under 16 before saturating.
function quantize(bits) {
  const pack=offset=>op('i32x4.trunc_sat_f32x4_s',op('f32x4.nearest',
    op('f32x4.mul',load('src',offset),'(v128.const f32x4 2048 2048 2048 2048)')))
  return '(global (export "bits") i32 (i32.const '+bits+'))\n'+fn('quantize','src size',[
    integers('i dst'),set('dst','src'),
    loop('i','size',32,[
      store('dst',op('i16x8.narrow_i32x4_s',pack(0),pack(16))),
      inc('src',32),inc('dst',16)
    ].join('\n'))
  ])
}

// Mix channels into one group of 16 outputs, or 8 for prediction.
// Each weight group begins with its bias. Only this intermediate is
// padded. Zero the halo instead of clearing an entire feature map.
function point(groups,unroll,fused,paired=false,bits=32) {
  const bytes=groups*16
  const total=groups*(paired?2:1)
  const quantized=bits!==32
  const tapBytes=bits===8?8:16
  const weight=offset=>bits===8?'(v128.load8x8_s offset='+offset+' (local.get $tap))':load('tap',offset)
  const accumulate=(k,input)=>quantized?
    set('s'+k,op('i32x4.add','s'+k,op('i32x4.dot_i16x8_s',input,'weight'))):
    mac('s'+k,input,'weight',fused)
  const result=k=>quantized?plus(load('bias',(k%groups)*16),op('f32x4.mul',
    op('f32x4.convert_i32x4_s','s'+k),load('bias',(k%groups)*16+bytes))):'s'+k
  return fn(paired?'mixPair':groups===4?'mix':'predict','src dst w h in out weights',[
    integers('x y g k p q tap pitch bias'),vectors([...names(total),'v','v2','weight']),
    set('pitch',mul(add('w',2),'out')),
    clear('dst',add('pitch','out')),
    inc('dst',add('pitch','out')),
    loop('y','h',1,[
      loop('x','w',paired?2:1,[
        set('tap','weights'),
        loop('g','out',bytes,[
          quantized?set('bias','tap'):'',
          times(total,j=>set('s'+j,quantized?'(v128.const i32x4 0 0 0 0)':load('tap',16*(j%groups)))),
          inc('tap',quantized?2*bytes:bytes),
          loop('k','in',4*unroll,[
            set('p',add('src','k')),
            times(unroll,m=>[
              set('v',splat('p',m*4)),
              paired?set('v2',splat(add('p','in'),m*4)):'',
              times(groups,j=>[
                set('weight',weight(tapBytes*(groups*m+j))),
                accumulate(j,'v'),
                paired?accumulate(groups+j,'v2'):''
              ].join('\n'))
            ].join('\n')),
            inc('tap',tapBytes*groups*unroll)
          ].join('\n')),
          set('q',add('dst','g')),
          times(groups,j=>store('q',result(j),16*j)),
          paired?times(groups,j=>store(add('q','out'),result(j+groups),16*j)):''
        ].join('\n')),
        inc('src',paired?mul('in',2):'in'), inc('dst',paired?mul('out',2):'out')
      ].join('\n')),
      clear('dst',mul(2,'out')),
      inc('dst',mul(2,'out'))
    ].join('\n')),
    clear('dst',op('i32.sub','pitch','out'))
  ])
}

// Each block holds a vec4 of bias followed by nine taps for those channels.
// The unsigned mask works because the channel counts are powers of two.
function depth(activate,fused) {
  return fn(activate?'depth':'logits','src dst w h out weights',[
    integers('i y pitch size mask kernel p'),vectors(['s']),
    set('size',mul('w','out')),set('pitch',add('size',mul('out',2))),
    set('mask',op('i32.sub','out',1)),
    loop('y','h',1,[
      loop('i','size',16,[
        set('kernel',add('weights',mul(op('i32.and','i','mask'),10))),
        set('p',add('src','i')),
        set('s',load('kernel')),
        times(3,r=>times(3,c=>mac('s',load(add('p',mul('pitch',r),mul('out',c))),
          load('kernel',16*(r*3+c+1)),fused))),
        store('dst',activate?relu('s'):'s'),
        inc('dst',16)
      ].join('\n')),
      inc('src','pitch')
    ].join('\n'))
  ])
}

// Reuse three taps per row and the overlapping input columns across
// adjacent outputs. Keep a scalar path for the last, odd-width pyramid level.
function stripe(n,fused) {
  return fn('depthStripe','src dst w h out weights',[
    integers('x y i pitch p kernel'),vectors([...names(n),...names(3,'k'),'input']),
    set('pitch',mul(add('w',2),'out')),
    loop('y','h',1,[
      loop('x','w',n,[
        loop('i','out',16,[
          set('kernel',add('weights',mul('i',10))),
          set('p',add('src','i')),
          times(n,j=>set('s'+j,load('kernel'))),
          times(3,r=>[
            times(3,j=>set('k'+j,load('kernel',16*(3*r+j+1)))),
            times(n+2,c=>[
              set('input',load(add('p',mul('pitch',r),mul('out',c)))),
              times(n,j=>c>=j&&c<j+3?mac('s'+j,'input','k'+(c-j),fused):'')
            ].join('\n'))
          ].join('\n')),
          times(n,j=>store(add('dst','i',mul('out',j)),relu('s'+j)))
        ].join('\n')),
        inc('src',mul('out',n)),inc('dst',mul('out',n))
      ].join('\n')),
      inc('src',mul('out',2))
    ].join('\n'))
  ])
}

// Form a complete 2 × 2 output tile from 4 × 4 inputs. When no skip
// connection needs those outputs, take the maximum before storing a single
// vector. ReLU commutes with this maximum on finite values.
function pooled(fused,cache) {
  const weight=i=>cache?'k'+i:load('kernel',16*(i+1))
  return fn('pooled','src dst w h out weights',[
    integers('x y i pitch p kernel'),vectors([...names(4),...names(cache?9:0,'k'),'input']),
    set('pitch',mul(add('w',2),'out')),
    loop('y','h',2,[
      loop('x','w',2,[
        loop('i','out',16,[
          set('kernel',add('weights',mul('i',10))),
          set('p',add('src','i')),
          times(4,j=>set('s'+j,load('kernel'))),
          cache?times(9,j=>set('k'+j,load('kernel',16*(j+1)))):'',
          times(4,r=>times(4,c=>[
            set('input',load(add('p',mul('pitch',r),mul('out',c)))),
            times(4,j=>{
              const x=c-(j%2), y=r-(j>>1)
              return x>=0 && x<3 && y>=0 && y<3 ? mac('s'+j,'input',weight(3*y+x),fused) : ''
            })
          ].join('\n'))),
          store(add('dst','i'),relu(maximum(maximum('s0','s1'),maximum('s2','s3'))))
        ].join('\n')),
        inc('src',mul('out',2)),inc('dst','out')
      ].join('\n')),
      inc('src',add('pitch',mul('out',2)))
    ].join('\n'))
  ])
}

function pool() {
  return fn('pool','src dst w h stride',[
    integers('x y i pitch p q'),
    set('pitch',mul(mul('w',2),'stride')),
    loop('y','h',1,[
      loop('x','w',1,[
        loop('i','stride',16,[
          set('p',add('src','i')),set('q',add('p','pitch')),
          store(add('dst','i'),maximum(maximum(load('p'),load(add('p','stride'))),
            maximum(load('q'),load(add('q','stride')))))
        ].join('\n')),
        inc('src',mul('stride',2)),inc('dst','stride')
      ].join('\n')),
      inc('src','pitch')
    ].join('\n'))
  ])
}

function expand() {
  return fn('expand','src dst w h',[
    integers('x y i p row'),
    loop('y','h',1,[
      set('row',add('src',mul(mul(op('i32.shr_u','y',1),'w'),128))),
      loop('x','w',1,[
        set('p',add('row',mul(op('i32.shr_u','x',1),256))),
        loop('i',256,16,store(add('dst','i'),plus(load(add('p','i')),load(add('dst','i'))))),
        inc('dst',256)
      ].join('\n'))
    ].join('\n'))
  ])
}

export function kernels({unroll=2,paired=false,stripes=1,fused=false,bits=32,shrink=false}={}) {
  if (![8,16,32].includes(bits) || (bits!==32 && unroll>8)) throw RangeError('Invalid weight format')
  if (![1,2,4,8,16].includes(unroll)) throw RangeError('Unexpected channel block')
  if (![1,2,4,8].includes(stripes)) throw RangeError('Unexpected stripe')
  return ['(module','(memory (export "memory") 4 128)',stem(fused),point(4,unroll,fused,false,bits),point(2,unroll,fused),
    depth(true,fused),depth(false,fused),pool(),expand(),
    bits===32?'':quantize(bits),shrink?pooled(fused,shrink==='cache'):'',
    paired?point(4,unroll,fused,true,bits):'',
    stripes>1?'(global (export "stripe") i32 (i32.const '+stripes+'))\n'+stripe(stripes,fused):'',
    ')'].join('\n')
}

export const variants = {
  ...Object.fromEntries([1,2,4,8,16].map(unroll=>[unroll,{unroll}])),
  paired:{paired:true},stripe:{stripes:4},fused:{fused:true},
  short:{paired:true,stripes:2},both:{paired:true,stripes:4},long:{paired:true,stripes:8},
  combined:{paired:true,stripes:4,fused:true},
  balanced:{paired:true,stripes:4,fused:true,unroll:4},
  int16:{paired:true,stripes:4,bits:16},
  int8:{paired:true,stripes:4,bits:8},
  single16:{stripes:4,bits:16,unroll:4},
  wide16:{paired:true,stripes:4,bits:16,unroll:4},
  pooled:{paired:true,stripes:4,shrink:true},
  cached:{paired:true,stripes:4,shrink:'cache'},
  pooled16:{paired:true,stripes:4,bits:16,shrink:true},
  cached16:{paired:true,stripes:4,bits:16,shrink:'cache'}
}
