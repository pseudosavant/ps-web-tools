// Apply the uncertainty model and the camera-aware correction on the same
// device as the packed graph. All per-frame inputs and outputs stay on GPU.
import assert from 'node:assert/strict'
import {uncertaintyGLSL} from './uncertainty16.js'
import {localShader17} from './local17.js'
import {change} from './profile18.mjs'

const f=n=>n.toFixed(9)
const weights=(v,type='vec4f')=>type+'('+v.map(f).join(',')+')'
const sum=(n,make)=>Array.from({length:n},(_,k)=>make(k)).join(' + ')
const directions=`
    let axis = select(vec2f(delta.x,0.),vec2f(0.,delta.y),i>=2);
    let d = select(axis,-axis,(i&1)!=0);`

function uncertainty18(fit) {
  uncertaintyGLSL(fit) // validate the same trained dimensions
  const {radii,rows,bias,edge}=fit
  const layer=rows.map(row=>{
    const terms=sum(radii.length+1,i=>'dot(f'+i+','+weights(row.slice(4*i,4*i+4))+')')
    return 'z += '+f(row.at(-1))+' * max(0., '+f(row.at(-2))+' + '+terms+');'
  })
  return `
  @group(0) @binding(0) var mask: texture_2d<f32>;
  fn riskRing(pos:vec2i,last:vec2i,c:vec4f,radius:i32) -> vec4f {
    var total = 0.;
    var peak = 0.;
    var weighted = 0.;
    var den = 0.;
    var energy = 0.;
    for (var i=0;i<4;i++) {
      let axis=select(vec2i(radius,0),vec2i(0,radius),i>=2);
      let d=select(axis,-axis,(i&1)!=0);
      let v=textureLoad(mask,clamp(pos+d,vec2i(0),last),0);
      let diff=v.gba-c.gba;
      let power=dot(diff,diff);
      let delta=v.r-c.r;
      let w=1./(1.+48.*power);
      total+=delta;
      peak=max(peak,abs(delta));
      weighted+=w*delta;
      den+=w;
      energy+=power;
    }
    return vec4f(total*.25,peak,weighted/den,min(1.,energy));
  }
  @fragment fn fs(@builtin(position) xy:vec4f) -> @location(0) f32 {
    let dim=vec2i(textureDimensions(mask));
    let pos=min(vec2i(xy.xy*4.),dim-1);
    let c=textureLoad(mask,pos,0);
    let p=(vec2f(pos)+.5)/vec2f(dim);
    let f0=vec4f(c.r,2.*min(c.r,1.-c.r),abs(2.*p.x-1.),p.y);
    ${radii.map((n,i)=>'let f'+(i+1)+'=riskRing(pos,dim-1,c,'+n+');').join('\n    ')}
    var z:f32=${f(bias)};
    ${layer.join('\n    ')}
    var risk=1./(1.+exp(-z));
    ${edge?'risk=min(1.,risk+'+f(edge)+'*(f0.y+.5*f1.y+.25*f2.y+.125*f3.y));':''}
    return risk;
  }`
}

// Accumulate the learned correction in f32 or f16. Geometry and the color
// projection use full precision even when the MLP uses half precision.
function correction18(fit,{gate,gain,half,scale,drive}) {
  localShader17(fit,{gate,gain})
  const {rings,stats,extra,layers,temporal18:temporal}=fit
  if(temporal)assert.ok(stats===8 && [3,4].includes(rings))
  const spatial=temporal?rings-1:rings
  assert.ok(!drive || temporal && drives18.includes(drive))
  const lead=drive==='lead18'
  const motion=drive==='moving18'?'smoothstep(.04,.6,c)':
    drive==='coherent18'?'smoothstep(.01,.4,c*abs(jump))':
    drive==='soft18'?'.4+.6*smoothstep(.04,.6,c)':null
  const v=half?'vec4h':'vec4f'
  const limit=fit.gate*gate
  const blocks=[]
  const radii=[1.5,3.75,10,26].slice(0,spatial)
  const probes=radii.map((r,i)=>{
    const k=i*(stats/4)+1
    return 'let r'+i+'=ring(p,rgb,a,stepUV*'+f(r)+(temporal?',drift':'')+');\n    '+
      'let h0_'+k+'='+v+'(r'+i+'.features);\n    '+
      (stats===8?'let h0_'+(k+1)+'='+v+'(r'+i+'.fine);\n    ':'')+
      'span=max(span,r'+i+'.features.w);'
  }).join('\n    ')
  for(const [i,{w,b}] of layers.entries()){
    const values=w.map((row,j)=>'('+f(b[j])+') + '+sum(row.length/4,
      k=>'dot(h'+i+'_'+k+','+weights(row.slice(4*k,4*k+4),v)+')'))
    if(i===layers.length-1)blocks.push('let z=f32('+values[0]+');')
    else for(let k=0;k<values.length;k+=4)
      blocks.push('let h'+(i+1)+'_'+k/4+'=max('+v+'(0.),'+v+'('+values.slice(k,k+4).join(',')+'));')
  }
  return `
  @group(0) @binding(0) var camera: texture_2d<f32>;
  @group(0) @binding(1) var linear: sampler;
  @group(0) @binding(2) var mask: texture_2d<f32>;
  @group(0) @binding(3) var riskMap: texture_2d<f32>;
  ${temporal?'@group(0) @binding(4) var prior: texture_2d<f32>; @group(0) @binding(5) var<uniform> valid:f32;':''}
  struct Probe {features:vec4f,fine:vec4f${temporal?',projected:f32':''}}
  fn ring(p:vec2f,rgb:vec3f,a:f32,delta:vec2f${temporal?',drift:vec3f':''})->Probe {
    var avg=vec3f(0.);
    var crossTerm=vec3f(0.);
    var m=0.;
    var total=0.;
    var energy=0.;
    var weighted=0.;
    var lo=1.;
    var hi=0.;
    var total2=0.;
    var weighted2=0.;
    for(var i=0;i<4;i++) {
      ${directions}
      let value=textureSampleLevel(mask,linear,p+d,0.);
      let diff=value.gba-rgb;
      let power=dot(diff,diff);
      let w=1./(.005+power);
      avg+=diff;
      crossTerm+=diff*value.r;
      energy+=power;
      total+=w;
      weighted+=w*value.r;
      lo=min(lo,value.r);
      hi=max(hi,value.r);
      m+=value.r;
      ${stats===8?'total2+=w*w;weighted2+=w*w*value.r;':''}
    }
    m*=.25;
    avg*=.25;
    let variance=.25*energy-dot(avg,avg);
    let projection=-dot(.25*crossTerm-avg*m,avg)/(.004+variance);
    let features=vec4f(2.*(m-a),2.*(weighted/total-a),clamp(projection,-1.,1.),hi-lo);
    let fine=${stats===8?'vec4f(2.*(weighted2/total2-weighted/total),clamp(10.*variance,0.,1.),.00125*total,4.*(a-lo)*(hi-a))':'vec4f(0.)'};
    return Probe(features,fine${temporal?',clamp(4.*dot(.25*crossTerm-avg*m,drift)/(.004+variance),-1.,1.)':''});
  }
  fn adjust(p:vec2f,rgb:vec3f,raw:vec4f,a:f32,risk:f32)->f32 {
    ${limit>0?'if(risk<='+f(limit)+'){return a;}':''}
    let diff=raw.gba-rgb;
    let h0_0=${v}(vec4f(2.*a-1.,4.*(a-raw.r),min(16.*dot(diff,diff),1.),2.*risk));
    let stepUV=1./vec2f(textureDimensions(mask));
    var span=0.;
    ${temporal?`var delta18=vec4f(0.);
    if (valid>0.) {delta18=raw-textureSampleLevel(prior,linear,p,0.);}
    let drift=delta18.gba;
    let jump=clamp(4.*delta18.r,-1.,1.);
    let q=abs(drift);
    let c=min(1.,12.*max(q.x,max(q.y,q.z)));`:''}
    ${motion?`let activity=${motion};
    if (activity==0.) {return a;}`:''}
    ${lead?`let dir=.28*clamp(delta18.r,-.6,.6);
    return clamp(a+dir*smoothstep(.1,.75,c)*smoothstep(0.,.12,risk),0.,1.);`:`
    ${probes}
    ${temporal?`let h0_${2*spatial+1}=${v}(vec4f(jump,abs(jump),c,jump*c));
    let h0_${2*spatial+2}=${v}(vec4f(r0.projected,r1.projected,${spatial===3?'r2.projected':'0.'},min(1.,30.*dot(drift,drift))));`:''}
    ${blocks.join('\n    ')}
    var bound=min(.62,1.85*a*(1.-a)+${f(extra)}*span);
    ${limit>0?'bound *= smoothstep('+f(limit)+','+f(2.5*limit)+',risk);':''}
    return clamp(a+${motion?'activity*':''}${f(gain)}*bound*clamp(z,-1.,1.),0.,1.);`}
  }
  @fragment fn fs(@builtin(position) xy:vec4f)->@location(0) vec4f {
    let p=xy.xy/(${f(scale)}*vec2f(textureDimensions(mask)));
    let rgb=textureSampleLevel(camera,linear,p,0.).rgb;
    let raw=textureSampleLevel(mask,linear,p,0.);
    let risk=textureSampleLevel(riskMap,linear,p,0.).r;
    var a=raw.r;
    ${drive && scale===1?'':'if(a>0. && a<1.) {a=guided(p,rgb);}'}
    return vec4f(adjust(p,rgb,raw,a,risk),rgb);
  }`
}

export const drives18=['moving18','coherent18','lead18','soft18','center18']
export function wgShaders18(uncertainty,fit,{gate=1,gain=1,half=false,scale=1.5,drive}={}) {
  assert.ok([.75,1,1.25,1.5,2].includes(scale))
  return {half,scale,temporal:!!fit.temporal18,risk:uncertainty18(uncertainty),lift:correction18(fit,{gate,gain,half,scale,drive})}
}

// The same generated shader runs in both the protected worker and the
// timestamp-controlled replay. Preserve history ping-pong independently
// from the new single-frame 8-bit intermediate.
export function wgStage18(source,fit) {
  const swap=(needle,value)=>{source=change(source,needle,value)}
  const guided=source.match(/fn guided\([^]*?return clamp\(acc\.x \/ acc\.y, 0\., 1\.\);\s*}/)?.[0]
  assert.ok(guided)
  const settings=fit?JSON.stringify(fit):'options.study16.wg18'
  swap('let a = refineDetail(uv, color, guided(uv, color));',
    'let a = guided(uv, color);')
  swap('const useBlur = mode === \'blur\'',
    `const stage18=${settings}
    if(!stage18 || !integer)throw Error('Missing packed correction renderer')
    const useBlur = mode === 'blur'`)
  swap('const resources = (program, ...items) =>',
    `pipeline(plane+stage18.risk,'r8unorm')
    pipeline((stage18.half?'enable f16;':'')+plane+${JSON.stringify(guided)}+stage18.lift,'rgba8unorm')
    const resources = (program, ...items) =>`)
  swap('const smoothing = masks.map(',`const [risk18,lift18]=(await Promise.all(jobs)).slice(-2)
    const map18=texture(width/4,height/4,'r8unorm').createView()
    const lifted18=texture(width*stage18.scale,height*stage18.scale,'rgba8unorm').createView()
    const shown18=[lifted18,lifted18]
    const riskGroups=masks.map(mask=>resources(risk18,mask))
    let liftGroups
    const smoothing = masks.map(`)
  swap('ingestGroup = resources(ingest, camera, sampler, { buffer: input.buffer })',
    `ingestGroup = resources(ingest, camera, sampler, { buffer: input.buffer })
      liftGroups=masks.map((mask,i)=>resources(lift18,camera,sampler,mask,map18,\n        ...(stage18.temporal?[masks[1-i],{buffer:history}]:[])))`)
  const count=source.split('= masks.map(mask => resources(').length-1
  assert.ok(count===3||count===4,'Unexpected number of matte consumers')
  source=source.replaceAll('= masks.map(mask => resources(','= shown18.map(mask => resources(')
  swap('draw(encoder, refine, smoothing[1 - index], masks[index])',
    `draw(encoder, refine, smoothing[1 - index], masks[index])
          draw(encoder,risk18,riskGroups[index],map18)
          draw(encoder,lift18,liftGroups[index],lifted18)`)
  return source
}
