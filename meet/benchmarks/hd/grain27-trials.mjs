// Lab-only transformations of the 0.8.0 shaders. These modules never
// run on a call outside the local benchmark.
function translate(s) {
  return s.replace(/let (\w+) = (.+);\s*\/\/(\w+)/g, '$3 $1 = $2;')
    .replaceAll('vec3f','vec3').replaceAll('vec2f','vec2')
    .replaceAll('textureDimensions(camera)','textureSize(source, 0)')
    .replaceAll('textureSampleLevel(camera, linear, uv','textureLod(source, p')
}

function ring({diagonal,dual,soft,protect,colorOnly,wide}) {
  const a = diagonal?'u-v':'u'
  const b = diagonal?'u+v':'v'
  const step = wide?'2.5':'1.5'
  return `
      let d = ${step}/vec2f(textureDimensions(camera)); //vec2
      let u = vec2f(d.x, 0.); //vec2
      let v = vec2f(0., d.y); //vec2
      let a = textureSampleLevel(camera, linear, uv-(${a}), 0.).rgb; //vec3
      let b = textureSampleLevel(camera, linear, uv+(${a}), 0.).rgb; //vec3
      let c = textureSampleLevel(camera, linear, uv-(${b}), 0.).rgb; //vec3
      let e = textureSampleLevel(camera, linear, uv+(${b}), 0.).rgb; //vec3
      let guide = vec3f(.299, .587, .114); //vec3
      let x = .5*(a+b)-rgb; //vec3
      let y = .5*(c+e)-rgb; //vec3
      let delta = vec2f(dot(a-b,guide),dot(c-e,guide)); //vec2
      let bend = vec2f(dot(x,guide),dot(y,guide)); //vec2
      let strength = 1./255.*(2.6+5.5*grain); //float
      let varY = strength*strength; //float
      let turn = .5*delta*delta + .65*bend*bend; //vec2
      let score = turn + vec2f(.85*varY); //vec2
      let w = score*score; //vec2
      let closest = mix(x,y,w.x/(w.x+w.y)); //vec3
      let tone = dot(closest,guide); //float
      let turnY = min(turn.x,turn.y); //float
      let bright = ${colorOnly?'0.':soft?'.75*varY/(varY + .31*turnY)':'.79*(1.-smoothstep(1.6*varY,7.*varY,turnY))'}; //float
      ${dual?`
      let f = textureSampleLevel(camera, linear, uv-u, 0.).rgb; //vec3
      let g = textureSampleLevel(camera, linear, uv+u, 0.).rgb; //vec3
      let h = textureSampleLevel(camera, linear, uv-v, 0.).rgb; //vec3
      let i = textureSampleLevel(camera, linear, uv+v, 0.).rgb; //vec3
      let offset = .125*(a+b+c+e+f+g+h+i)-rgb; //vec3
      let axis = .25*(f+g+h+i)-rgb; //vec3
      let yAxis = dot(axis,guide); //float
      let detail = dot(.5*(x+y),guide)-yAxis; //float
      let guard = 1.-smoothstep(.65*varY,2.5*varY,detail*detail); //float
      let lum = mix(.35*yAxis,tone,guard)*bright; //float`:`
      let offset = .5*(x+y); //vec3
      let lum = tone*bright; //float`}
      let chroma = offset - vec3f(dot(offset,guide)); //vec3
      let distance = dot(chroma,chroma); //float
      let fade = 1.-smoothstep(16.*varY,65.*varY,distance); //float
      let t = ${protect?'1.-smoothstep(2.*varY,6.*varY,turnY)':'1.'}; //float
      return rgb + min(1.,grain*2.8)*(vec3f(lum)+chroma*fade*t*.91);`
}
function probe(mode,base) {
  const words = mode.split('-')
  const test = token=>words.includes(token)
  const body = ring({diagonal:!test('axis'),dual:test('dual'),soft:test('soft'),protect:test('guard'),
    colorOnly:test('color'),wide:test('wide')})
  const slope = test('low')?'smoothstep(.002,.23,total/96.)':'smoothstep(.009,.39,total/96.)'
  const code = base.replaceAll('smoothstep(.18, .52, total/96.)',slope)
    .replace(/(if \(grain <= 0\.\) [^\n]+)[\s\S]*?\n    }/g,(m,head)=>head+(head.includes('{')?body:translate(body))+'\n    }')
  if (!code.includes('vec3 chroma') || !code.includes('let chroma')) throw Error('no shader')
  return code
}
export function variants(mode, get) {
  const file = 'longpipe-noise.js'
  const base = get(file)
  if (mode==='always') return {[file]:base.replaceAll('return smoothstep(.18, .52, total/96.);','return 1.;')}
  if (mode==='more') return {[file]:base.replaceAll('smoothstep(.18, .52, total/96.)','smoothstep(.006, .18, total/96.)')}
  if (mode.startsWith('ring')) return {[file]:probe(mode,base)}
  if (mode.startsWith('split')) {
    let files=splitNoise(mode,get)
    if (mode.includes('-span')) files=spanNoise(files,mode)
    files=fastNoise(tuneNoise(files,mode),mode)
    if (mode.includes('-pre')) files=prefilter(files,mode)
    if (mode.includes('-key')) files=keyHistory(files,mode.includes('key2'))
    if (mode.includes('-lift')) files=liftGate(files)
    if (mode.includes('-mono')) files=mono(files)
    if (mode.includes('-flow')) files=motionCheck(files,mode)
    if (mode.includes('-word')) files=inplace(files)
    if (mode.includes('-merged')) files=merged(files)
    if (mode.includes('-external')) files=external(files)
    return files
  }
  if (mode.startsWith('axis')) return {[file]:axis(mode,base)}
  if (mode.startsWith('time-axis')) return temporal(mode,get,axis(mode,base))
  if (mode.startsWith('time')) return temporal(mode,get,mode.includes('ring') ? probe(mode,base) :
    base.replaceAll('smoothstep(.18, .52, total/96.)','smoothstep(.008,.31,total/96.)'))
  throw Error('Unknown trial '+mode)
}

// Use one additional render target to test local history. In the image-only
// benchmark the first old texture is zero filled by WebGPU. The app never
// installs these programs. A new device starts each independent sequence.
function temporal(mode,get,noise) {
  const parts=mode.split('-')
  const raw=parts.includes('raw'), guarded=parts.includes('guard')
  const prior=get('longpipe-webgpu.js')
  const a=mode.includes('heavy')?'.84':mode.includes('light')?'.52':'.7'
  const scale=guarded?'1.2':parts.includes('free')?'3.8':'2.'
  const compute=parts.includes('split') ? splitFlow(mode) : parts.includes('flow') ? flow(mode) : `
      let old = textureLoad(previousColor,vec2u(p.xy),0);
      let now = textureLoad(camera,vec2u(p.xy),0).rgb;
      let filtered = cleanCamera(now,uv,grain);
      let guide = vec3f(.299,.587,.114);
      let delta = filtered-old.rgb;
      let dy = dot(delta,guide);
      let du = delta - dy;
      let variance = pow((2.+5.*grain)/255.,2.);
      let change = max(dy*dy,.13*dot(du,du));
      let w = old.a * ${a} * (1.-smoothstep(${scale}*variance,${scale}*3.*variance,change));
      let blend = mix(filtered,old.rgb,w);
      var result: Output;
      result.screen=vec4f(blend * levels.rgb + levels.a,1.);
      result.prior=vec4f(${raw?'filtered':'blend'},1.);
      return result;`
  function swap(s,a,b){
    if(!s.includes(a))throw Error(a)
    return s.replace(a,()=>b)
  }
  let text=swap(prior,'if (imageOnly) return `${input}\n    ${start}\n      return vec4f(${correct(foreground)}, 1.);',
    'if (imageOnly) return `${input}\n    @group(0) @binding(3) var previousColor: texture_2d<f32>;\n    struct Output { @location(0) screen: vec4f, @location(1) prior: vec4f };\n    ${start.replace("@location(0) vec4f {", "Output {")}\n'+compute)
  text=swap(text,'targets: [{ format }]','targets: code.includes("previousColor") ? [{format},{format:"rgba8unorm"}] : [{format}]')
  text=swap(text,'let source, camera','let buffers, views\n    let source, camera')
  text=swap(text,'finishGroups = [device.createBindGroup({ layout: finish.getBindGroupLayout(0), entries })]',`
        buffers?.forEach(t=>t.destroy())
        buffers=[0,1].map(()=>texture(w,h,'rgba8unorm'))
        views=buffers.map(t=>t.createView())
        finishGroups=views.map((_,i)=>device.createBindGroup({layout:finish.getBindGroupLayout(0),
          entries:[...entries,{binding:3,resource:views[1-i]}]}))`)
  text=swap(text,"storeOp: 'store' }]","storeOp: 'store' },...(program===finish?[{view:views[index],clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}]:[])]")
  text=swap(text,'finishGroups[0], target','finishGroups[index], target')
  return {'longpipe-webgpu.js':text,'longpipe-noise.js':noise}
}

// Compare a noise-scaled directional estimate against color-only and
// dual-radius variants. Traces are normalized to 8-bit camera values.
function axis(mode,base) {
  const parts = new Set(mode.split('-'))
  const has = key=>parts.has(key)
  // Maintain true sample separation on 4:2:0 input.
  const step = has('wide')?'2.5':has('mid')?'1.875':'1.5'
  const probe = has('tap')?'smoothstep(.004,.14,total/96.)':
    has('slope')?'smoothstep(.006,.24,total/96.)':'smoothstep(.009,.17,total/96.)'
  const body = `
      let d = ${step}/vec2f(textureDimensions(camera)); //vec2
      let u = vec2f(d.x, 0.); //vec2
      let v = vec2f(0., d.y); //vec2
      let a = textureSampleLevel(camera, linear, uv-u, 0.).rgb; //vec3
      let b = textureSampleLevel(camera, linear, uv+u, 0.).rgb; //vec3
      let c = textureSampleLevel(camera, linear, uv-v, 0.).rgb; //vec3
      let e = textureSampleLevel(camera, linear, uv+v, 0.).rgb; //vec3
      let guide = vec3f(.299, .587, .114); //vec3
      let x = .5*(a+b)-rgb; //vec3
      let y = .5*(c+e)-rgb; //vec3
      let delta = vec2f(dot(a-b,guide),dot(c-e,guide)); //vec2
      let bend = vec2f(dot(x,guide),dot(y,guide)); //vec2
      let turn = ${has('sensitive')?'.67':'.45'}*delta*delta + .72*bend*bend; //vec2
      let strength = (2.4+5.9*grain)/255.; //float
      let variance = strength*strength; //float
      let normalized = turn + vec2f(${has('soft')?'2.':'1.'}*variance); //vec2
      let w = normalized*normalized; //vec2
      let axisY = w.x/(w.x+w.y); //float
      let quiet = mix(x,y,axisY); //vec3
      let turnY = min(turn.x,turn.y); //float
      let brighten = ${has('fade')?'.78*(1.-smoothstep(1.*variance,4.*variance,turnY))':
        has('sharp')?'.8*variance/(variance+.5*turnY)':'.81*(1.-smoothstep(1.65*variance,6.5*variance,turnY))'}; //float
      let dy = dot(quiet,guide)*brighten; //float
      ${has('diag')?`
      let p1 = (u+v)*1.6666667; //vec2
      let p2 = (u-v)*1.6666667; //vec2
      let f = textureSampleLevel(camera, linear, uv-p1, 0.).rgb; //vec3
      let g = textureSampleLevel(camera, linear, uv+p1, 0.).rgb; //vec3
      let h = textureSampleLevel(camera, linear, uv-p2, 0.).rgb; //vec3
      let i = textureSampleLevel(camera, linear, uv+p2, 0.).rgb; //vec3
      let offset = mix(.25*(f+g+h+i)-rgb,.5*(x+y),.25); //vec3`:`
      let offset = .5*(x+y); //vec3`}
      let chroma = offset - vec3f(dot(offset,guide)); //vec3
      let sat = dot(chroma,chroma); //float
      let weight = 1.-smoothstep(12.*variance,50.*variance,sat); //float
      let edge = ${has('flat')?'1.':'1.-smoothstep(8.*variance,40.*variance,max(turn.x,turn.y))'}; //float
      let col = ${has('axiscolor')?'mix(quiet - dot(quiet,guide),chroma,edge)':'chroma*edge'}; //vec3
      return rgb + min(1.,grain*2.8)*(vec3f(dy)+col*weight*.94);`
  return base.replaceAll('smoothstep(.18, .52, total/96.)',probe)
    .replace(/(if \(grain <= 0\.\) [^\n]+)[\s\S]*?\n    }/g,(m,head)=>head+(head.includes('{')?body:translate(body))+'\n    }')
}

function flow(mode) {
  const tags=new Set(mode.split('-'))
  const has=tag=>tags.has(tag)
  const r=has('wide')?'2.5':has('mid')?'1.875':'1.5'
  const coordinates=['-u','+u','-v','+v'].slice(0,has('pair')?2:4)
  const sample=t=> coordinates.map(offset=>'textureSampleLevel('+t+', linear, uv'+offset+', 0.).rgb').join('+')
  const n=coordinates.length
  const scale=has('guard')?'.15':has('soft')?'.6':'.3'
  const weight=has('heavy')?'.81':has('light')?'.55':'.69'
  return `
      let old = textureLoad(previousColor,vec2u(p.xy),0);
      let now = textureLoad(camera,vec2u(p.xy),0).rgb;
      let filtered = cleanCamera(now,uv,grain);
      let luma = vec3f(.299,.587,.114);
      let d = ${r}/vec2f(textureDimensions(camera));
      let u = vec2f(d.x,0.);
      let v = vec2f(0.,d.y);
      let local = (${sample('camera')})/${n}.;
      let previous = (${sample('previousColor')})/${n}.;
      let centerDiff = filtered - old.rgb;
      let meanDiff = local - previous;
      let dy = dot(centerDiff,luma);
      let low = dot(meanDiff,luma);
      let du = centerDiff - dy;
      let uvDiff = meanDiff - low;
      let variance = pow((1.8 + 4.8*grain)/255.,2.);
      let center = max(dy*dy,.115*dot(du,du));
      let patchDelta = max(low*low,.074*dot(uvDiff,uvDiff));
      let change = max(center*.26,patchDelta/${scale});
      let stable = 1. - smoothstep(variance,variance*4.,change);
      let gain = old.a * min(1.,grain*4.) * ${weight} * stable;
      let history = ${has('clamp')?'clamp(old.rgb,filtered-vec3f(1.6*sqrt(variance)),filtered+vec3f(1.6*sqrt(variance)))':'old.rgb'};
      let blend = mix(${has('retain')?'mix(filtered,now,.48*stable)':'filtered'},history,gain);
      var result: Output;
      result.screen=vec4f(blend * levels.rgb + levels.a,1.);
      result.prior=vec4f(blend,1.);
      return result;`
}

// Estimate grain in brightness and in color separately. Use the same
// diagonal samples to limit work on the vertex path.
function splitNoise(mode,get) {
  const parts = new Set(mode.split('-'))
  const has = key=>parts.has(key)
  const header = (code,wg) => {
    const v2 = wg ? 'vec2f':'vec2'
    const next = code.replaceAll('grain: f32','grain: vec2f').replaceAll('float grain','vec2 grain')
      .replace('disturbance() -> f32','disturbance() -> vec2f')
      .replace('float disturbance()', 'vec2 disturbance()')
      .replace('return 0.;','return '+v2+'(0.);')
      .replace('var total = 0.;','var total = vec3f(0.);')
      .replace('float total = 0.;','vec3 total = vec3(0.);')
    const estimate = `
        let delta = (a+d)-(b+c); //vec3
        let gray = dot(delta, vec3f(.299,.587,.114)); //float
        let chroma = .5*(abs(delta.r-gray)+abs(delta.b-gray)); //float
        let span = maximum(max(abs(a-d), abs(b-c))); //float
        let wt = 1.-smoothstep(24./255., 68./255., span); //float
        total += vec3f(min(abs(gray),20./255.),min(chroma,32./255.),1.)*wt;
      }
      return total.xy / max(total.z,34.);`
    return next.replace(/\s*\w+ signal = maximum[\s\S]*?return smoothstep\(.18, .52, total\/96.\);/,
      wg ? estimate:translate(estimate))
  }
  const base=get('longpipe-noise.js')
  const pos=base.indexOf('export const noiseGLSL')
  const clean = `
      let gate = smoothstep(vec2f(1.35,.85)/255.,vec2f(3.3,2.8)/255.,grain); //vec2
      if (max(gate.x,gate.y) <= 0.) { return rgb; }
      let sigma = max(vec2f(1.8,2.)/255.,grain*vec2f(.67,${has('hot')?'1.25':'1.'})); //vec2
      let d = ${has('mid')?'1.875':has('wide')?'2.5':'1.5'}/vec2f(textureDimensions(camera)); //vec2
      let u = vec2f(d.x, 0.); //vec2
      let v = vec2f(0., d.y); //vec2
      let a = textureSampleLevel(camera, linear, uv-u, 0.).rgb; //vec3
      let b = textureSampleLevel(camera, linear, uv+u, 0.).rgb; //vec3
      let c = textureSampleLevel(camera, linear, uv-v, 0.).rgb; //vec3
      let e = textureSampleLevel(camera, linear, uv+v, 0.).rgb; //vec3
      let guide = vec3f(.299,.587,.114); //vec3
      let x = .5*(a+b)-rgb; //vec3
      let y = .5*(c+e)-rgb; //vec3
      let delta = vec2f(dot(a-b,guide),dot(c-e,guide)); //vec2
      let bend = vec2f(dot(x,guide),dot(y,guide)); //vec2
      let turn = .45*delta*delta + .72*bend*bend; //vec2
      let variance = sigma.x*sigma.x; //float
      let normalized = turn + vec2f(1.1*variance); //vec2
      let w = normalized*normalized; //vec2
      let axisY = w.x/(w.x+w.y); //float
      let quiet = mix(x,y,axisY); //vec3
      let turnY = min(turn.x,turn.y); //float
      let brighten = ${has('sharp')?'.84*variance/(variance+.39*turnY)':'.81*(1.-smoothstep(1.7*variance,6.*variance,turnY))'}; //float
      let dy = dot(quiet,guide)*brighten; //float
      ${has('diag')?`
      let p1 = (u+v)*${has('far')?'2.5':'1.6666667'}; //vec2
      let p2 = (u-v)*${has('far')?'2.5':'1.6666667'}; //vec2
      let f = textureSampleLevel(camera, linear, uv-p1, 0.).rgb; //vec3
      let g = textureSampleLevel(camera, linear, uv+p1, 0.).rgb; //vec3
      let h = textureSampleLevel(camera, linear, uv-p2, 0.).rgb; //vec3
      let i = textureSampleLevel(camera, linear, uv+p2, 0.).rgb; //vec3
      let offset = mix(.25*(f+g+h+i)-rgb,.5*(x+y),.25); //vec3`:`
      let offset = .5*(x+y); //vec3`}
      let chroma = offset - vec3f(dot(offset,guide)); //vec3
      let sat = dot(chroma,chroma); //float
      let varC = sigma.y*sigma.y; //float
      let weight = 1.-smoothstep(6.*varC,25.*varC,sat); //float
      let edge = ${has('flat')?'1.':'1.-smoothstep(8.*variance,40.*variance,max(turn.x,turn.y))'}; //float
      let col = ${has('axiscolor')?'mix(quiet - dot(quiet,guide),chroma,edge)':'chroma*edge'}; //vec3
      return rgb + vec3f(dy*gate.x)+col*weight*gate.y*.94;`
  const body=has('probe')?`
      if (grain.x>=0.) { return vec3f(8.*grain.x,8.*grain.y,0.); }`+clean:clean
  const file=header(base.slice(0,pos),true).replace(/\s*if \(grain <= 0\.\)[\s\S]*?\n    }/,body+'\n    }')+
    header(base.slice(pos),false).replace(/\s*if \(grain <= 0\.\)[\s\S]*?\n    }/,translate(body)+'\n    }')
  const changed = name => get(name).replaceAll('flat) grain: f32','flat) grain: vec2f')
  if (has('flow')) return temporal(mode,changed,file)
  return {'longpipe-noise.js':file,'longpipe-webgpu.js':changed('longpipe-webgpu.js')}
}

// Use the patch's mean change to reject motion earlier than the center
// alone. Keep the chroma gate independent of the brightness noise.
function splitFlow(mode) {
  const tag = new Set(mode.split('-'))
  const has = x=>tag.has(x)
  const spatial = has('retain')?'.45':has('gentle')?'.22':'0.'
  const multiplier = has('guard')?'.17':has('soft')?'.68':'.34'
  const weight=has('heavy')?'.8':has('light')?'.49':'.66'
  const body = flow(mode)
  const head=body.slice(0,body.indexOf('let variance ='))
  return head+`let scale = max(vec2f(1.35,1.8)/255., grain*vec2f(.625,.86));
      let gate = smoothstep(vec2f(1.2,1.1)/255.,vec2f(3.4,3.)/255.,grain);
      let ss = scale*scale;
      let highY = dy*dy;
      let highC = dot(du,du);
      let meanY = low*low;
      let meanC = dot(uvDiff,uvDiff);
      let high = max(highY/ss.x,.25*highC/ss.y);
      let zone = max(meanY/ss.x,.14*meanC/ss.y);
      let shift = ${has('center')?'high*.8':'max(high*.33,zone/'+multiplier+')'};
      let stable = (1.-smoothstep(.75,3.,shift))*old.a;
      let wt = ${weight} * stable;
      let near = mix(filtered,now,stable*${spatial});
      let change = old.rgb-near;
      let tone = dot(change,luma);
      let blend = near + wt*(gate.y * change + (gate.x-gate.y)*tone);
      var result: Output;
      result.screen=vec4f(blend * levels.rgb + levels.a,1.);
      result.prior=vec4f(blend,1.);
      return result;`
}

// Compare scalar history, an actual external camera texture and repeated
// conversion. Isolate this work from the deployed background renderer.
function mono(files) {
  const k='longpipe-webgpu.js'
  let text=files[k]
  const swap=(a,b)=>{
    if(!text.includes(a)) throw Error(a)
    text=text.replace(a,()=>b)
  }
  swap('format:"rgba8unorm"','format:"r8unorm"')
  swap("buffers=[0,1].map(()=>texture(w,h,'rgba8unorm'))","buffers=[0,1].map(()=>texture(w,h,'r8unorm'))")
  swap('let centerDiff = filtered - old.rgb;','let centerDiff = vec3f(dot(filtered,luma) - old.r);')
  swap('let meanDiff = local - previous;', 'let meanDiff = vec3f(dot(local,luma) - previous.r);')
  swap('shift))*old.a','shift))*select(0.,1.,old.r>0.)')
  swap('let change = old.rgb-near;', 'let change = vec3f(old.r-dot(near,luma));')
  swap('result.prior=vec4f(blend,1.);','result.prior=vec4f(dot(blend,luma),0.,0.,1.);')
  files[k]=text
  return files
}

function external(files) {
  const key='longpipe-webgpu.js'
  let text=files[key]
  // The original path remains available if the browser can't import, but
  // insist on successful validation for this specific benchmark.
  const start=text.indexOf('fast = compile(')
  const end=text.indexOf('} catch',start)
  if(start<0||end<0)throw Error('Missing external conversion')
  const history=text.includes('previousColor')
  text=text.slice(0,start)+`fast = compile(composite(false, false, noise, meter, true)
            .replace('camera: texture_2d<f32>', 'camera: texture_external')
            .replaceAll(/textureLoad\\(camera, (.*?), 0\\)\\.rgb/g,'textureLoad(camera, $1).rgb')
            .replaceAll(/textureLoad\\(camera,vec2u\\(p.xy\\),0\\)/g,'textureLoad(camera,vec2u(p.xy))')
            .replaceAll(/textureSampleLevel\\(camera, linear, (.*?), 0\\.\\)/g,'textureSampleBaseClampToEdge(camera, linear, $1)'),format)
        `+text.slice(end)
  text=text.replace('if (!error) directColor = program','if (error) throw error; directColor = program')
    .replace('imageOnly && meter && !noise','imageOnly && meter')
    .replace('resources(directColor, video, { buffer: color })',
      'resources(directColor, video, sampler, { buffer: color }'+(text.includes('previousColor[cell]')?',{buffer:saved}':history?',views[1-index]':'')+')')
    .replace('program===finish?[','(program===finish||program===directColor)?[')
    .replace('if (error && imported) {', 'if(error) throw error\n            if (error && imported) {')
    .replace('const validate = reconfigure', "if(!fused) throw Error('External camera unavailable')\n        const validate = reconfigure")
  files[key]=text
  return files
}

// Alpha stores the previous neighborhood's brightness. One lookup then
// tests both the predicted pixel and its neighborhood. A zero key marks
// an uninitialized cell. No CPU readback or extra blur passes.
function keyHistory(files,small) {
  const k='longpipe-webgpu.js'
  let text=files[k]
  function swap(a,b) {
    if(!text.includes(a))throw Error(a)
    text=text.replace(a,()=>b)
  }
  const start=text.indexOf('let previous = (textureSampleLevel(previousColor')
  const end=text.indexOf('let centerDiff = filtered',start)
  if(start<0||end<0)throw Error('Cannot find history')
  text=text.slice(0,start)+text.slice(end)
  swap('let meanDiff = local - previous;', 'let meanDiff = vec3f(dot(local,luma)-old.'+(small?'g':'a')+');')
  swap('shift))*old.a','shift))*select(0.,1.,old.'+(small?'g':'a')+'>0.)')
  swap('result.prior=vec4f(blend,1.);',small?
    'result.prior=vec4f(dot(blend,luma),max(.004,dot(local,luma)),0.,1.);':
    'result.prior=vec4f(blend,max(.004,dot(local,luma)));')
  if(small) {
    swap('format:"rgba8unorm"','format:"rg8unorm"')
    swap("buffers=[0,1].map(()=>texture(w,h,'rgba8unorm'))","buffers=[0,1].map(()=>texture(w,h,'rg8unorm'))")
    swap('let centerDiff = filtered - old.rgb;','let centerDiff = vec3f(dot(filtered,luma) - old.r);')
    swap('let change = old.rgb-near;', 'let change = vec3f(old.r-dot(near,luma));')
  }
  files[k]=text
  return files
}
function liftGate(files) {
  const k='longpipe-noise.js'
  let s=files[k]
  const cut=s.indexOf('export const noiseGLSL')
  const gate=s.match(/let gate = .+?;/)[0]
  const sigma=s.match(/let sigma = .+?;/)[0]
  const pre=s.slice(0,cut).replaceAll('grain: vec2f','grain: vec4f')
    .replace(gate,'let gate = grain.zw;').replace(sigma,'let sigma = grain.xy;')
    .replace('return Field(pos, disturbance());','let grain = disturbance();\n      '+gate+'\n      '+sigma+'\n      return Field(pos,vec4f(sigma,gate));')
  files[k]=pre+s.slice(cut)
  const g='longpipe-webgpu.js'
  files[g]=files[g].replaceAll('flat) grain: vec2f','flat) grain: vec4f')
    .replace(/let scale = max\(vec2f\(1.35,1.8\).+?;/,'let scale = grain.xy*vec2f(.933,.86);')
    .replace(/let gate = smoothstep\(vec2f\(1.2,1.[16]\).+?;/,'let gate = grain.zw;')
  return files
}

function spanNoise(files,mode) {
  const key='longpipe-noise.js'
  let text=files[key]
  const step=mode.includes('span6')?6:mode.includes('span10')?10:8
  const div=mode.includes('half')?2:3
  const precision=mode.includes('softgate')?'1.25':'1.6'
  const v=(wg,type)=>wg?type+'f':type
  const patch=(src,wg)=>{
    const vec=v(wg,'vec4')
    const pair=wg?'vec2u':'ivec2'
    let out=src.replace(wg?'var total = vec3f(0.);':'vec3 total = vec3(0.);',
      wg?'var total = vec4f(0.);':'vec4 total = vec4(0.);')
    const p=wg?'let a = textureLoad(camera, p, 0).rgb;':'vec3 a = texelFetch(source, p, 0).rgb;'
    const code=wg?
      `let wide = i%${div}u == 0u;
        let stepSize = select(2u,${step}u,wide);
        let nearWeight = select(1.,0.,wide);`:
      `bool wide = i%${div} == 0;
        int stepSize = wide ? ${step}:2;
        float nearWeight = wide ? 0.:1.;`
    out=out.replace(p,code+'\n        '+p)
    for (const [before,after] of [['2, 0','stepSize, 0'],['0, 2','0, stepSize'],['2, 2','stepSize, stepSize']]) {
      out=out.replace('p+'+pair+'('+before+')','p+'+pair+'('+after+')')
    }
    out=out.replace(/total \+= vec3f?\(min\(abs\(gray\)[^;]+;/,`total += ${vec}(nearWeight*min(abs(gray),20./255.),min(chroma,32./255.),nearWeight,1.)*wt;`)
      .replace('return total.xy / max(total.z,34.);','return total.xy / max(total.zw,'+v(wg,'vec2')+'(21.,34.));')
      .replace('1.35,.85','1.35,'+precision)
    return out
  }
  const cut=text.indexOf('export const noiseGLSL')
  files[key]=patch(text.slice(0,cut),true)+patch(text.slice(cut),false)
  return files
}
function tuneNoise(files,mode) {
  const tags=new Set(mode.split('-'))
  const k='longpipe-noise.js'
  let text=files[k]
  // Test a stronger luma response and fewer texture taps while keeping
  // the old baseline, frame sequence and camera sample sites unchanged.
  if(tags.has('v1')) text=text.replaceAll('(.67,','(.77,')
  if(tags.has('v2')) text=text.replaceAll('(.67,','(.87,')
  if(tags.has('v3')) text=text.replaceAll('(.67,','(.95,')
  if(tags.has('twotap')) {
    text=text.replace(/^.*?\b[hi] = texture(?:SampleLevel|Lod)\([^\n]+\n/gm,'')
      .replaceAll('.25*(f+g+h+i)-rgb,.5*(x+y),.25','.5*(f+g)-rgb,.5*(x+y),.45')
  }
  if(tags.has('noedge')) text=text.replaceAll('8.*variance,40.*variance','2.*variance,16.*variance')
  if(tags.has('temp')) {
    const g='longpipe-webgpu.js'
    files[g]=files[g].replace('grain*vec2f(.625,.86)','grain*vec2f(.63,1.28)')
      .replace('vec2f(1.2,1.1)','vec2f(1.2,1.6)')
  }
  if(tags.has('weights')) {
    text=text.replaceAll('.45*delta*delta + .72*bend*bend','.78*delta*delta + .5*bend*bend')
  }
  if(tags.has('robust')) {
    text=text.replaceAll('6.*varC,25.*varC','10.*varC,38.*varC')
  }
  files[k]=text
  return files
}

// Ping-pong the existing camera input, with a bounded recursive average
// during conversion. Only the image adjustment benchmark uses this path.
function prefilter(files,mode) {
  const key='longpipe-webgpu.js'
  let s=files[key]
  const tags=new Set(mode.split('-'))
  const has=t=>tags.has(t)
  const extra=has('guide')
  const strength=has('firm')?'.79':has('weak')?'.48':'.64'
  const threshold=has('strict')?'1.':'1.9'
  const swap=(a,b)=>{
    if(!s.includes(a))throw Error('Missing prefilter hook '+a)
    s=s.replace(a,()=>b)
  }
  const a=s.indexOf('candidate = compile(`')
  const b=s.indexOf("} catch",a)
  if (a<0||b<0)throw Error('Missing conversion')
  s=s.slice(0,a)+`const vertex = noise.vertex.replaceAll(/textureLoad\\(camera, (.*?), 0\\)\\.rgb/g,'textureLoad(camera, $1).rgb')
          candidate = compile(\`\${vertex}
          @group(0) @binding(0) var camera: texture_external;
          @group(0) @binding(1) var prior: texture_2d<f32>;
          ${extra?'@group(0) @binding(2) var linear: sampler;':''}
          @fragment fn fs(@builtin(position) p:vec4f, @location(0) @interpolate(flat) grain:vec2f) -> @location(0) vec4f {
            let i = vec2u(p.xy);
            let c = textureLoad(camera,i).rgb;
            let old = textureLoad(prior,i,0);
            let gate = smoothstep(vec2f(1.4,1.3)/255.,vec2f(3.5,3.)/255.,grain);
            let diff = old.rgb-c;
            let y = vec3f(.299,.587,.114);
            let dy = dot(diff,y);
            let duv = diff-dy;
            let sigma = max(grain*vec2f(.63,1.),vec2f(2.)/255.);
            let ss = sigma*sigma;
            let cost = max(dy*dy/ss.x,.2*dot(duv,duv)/ss.y);
            ${extra?`let scale = 1./vec2f(textureDimensions(camera));
            let uv = p.xy*scale;
            let d = vec2f(1.,1.)*scale;
            let nearA = textureSampleBaseClampToEdge(camera,linear,uv-d).rgb;
            let nearB = textureSampleBaseClampToEdge(camera,linear,uv+d).rgb;
            let recentA = textureSampleLevel(prior,linear,uv-d,0.).rgb;
            let recentB = textureSampleLevel(prior,linear,uv+d,0.).rgb;
            let shift = dot(recentA+recentB-nearA-nearB+diff,y)/3.;
            let energy = max(cost*.65,shift*shift/ss.x*2.2);`:'let energy = cost;'}
            let confidence = old.a*(1.-smoothstep(${threshold},${threshold}*4.,energy));
            let fix = gate.y*diff+(gate.x-gate.y)*dy;
            return vec4f(c+${strength}*confidence*fix,1.);
          }\`,'rgba8unorm')
        `+s.slice(b)
  swap('if (!error) convert = program','if (error) throw error; convert = program')
  swap('let source, camera,','let storage, sources, sampleViews\n    let source, camera,')
  swap('if (probe) sampleGroup = resources(probe, camera, sampler)',`if (changedSize) {
        storage?.[1].destroy()
        storage=[source,texture(w,h,'rgba8unorm')]
        sources=storage.map(t=>t.createView())
        sampleViews=sources.map(v=>resources(probe,v,sampler))
      }`)
  swap('function resize(w, h) {','function resize(w,h){\n      const changedSize=!sources || !source || source.width!==w || source.height!==h')
  swap('finishGroups = [device.createBindGroup({ layout: finish.getBindGroupLayout(0), entries })]',
    `finishGroups=sources.map(v=>device.createBindGroup({layout:finish.getBindGroupLayout(0),
          entries:[{binding:0,resource:v},...entries.slice(1)]}))`)
  swap('const recent = now > last',`camera=sources[index]
        sampleGroup=sampleViews[index]
        const recent = now > last`)
  swap('resources(convert, video)', 'resources(convert,video,sources[1-index]'+(extra?',sampler':'')+')')
  swap('finishGroups[0], target','finishGroups[index], target')
  swap('if (!imported) {','if (!imported) throw Error("Missing conversion")\n        if (!imported) {')
  files[key]=s
  return files
}

function fastNoise(files,mode) {
  const key='longpipe-noise.js'
  const tags=new Set(mode.split('-'))
  const has=t=>tags.has(t)
  let text=files[key]
  if(has('jitter')) {
    text=text.replace('100u + 8u*cell)) / 960u;', '100u + 8u*cell)) / 960u + (vec2u(5u, 3u)*i % 8u);')
      .replace('100+8*cell))/960;', '100+8*cell))/960 + (ivec2(5,3)*i % 8);')
  }
  if(has('lean')){
    text=text.replace(/^.*?\bquiet = mix\(x,y,axisY\);[^\n]+\n/gm,'')
      .replaceAll('dot(quiet,guide)*brighten','mix(bend.x,bend.y,axisY)*brighten')
  }
  if(has('tilt')||has('tilt2')){
    const g=has('tilt2')?'.2':'.1'
    text=text.replaceAll('(d.x, 0.)','(d.x,'+g+'*d.y)')
      .replaceAll('(0., d.y)','(-'+g+'*d.x,d.y)')
  }
  if(has('bias')) text=text.replaceAll('(.77,','(.82,').replaceAll('1.1*variance','1.65*variance')
  if(has('short')) text=text.replaceAll('96u','64u').replaceAll('i < 96','i < 64')
    .replaceAll('% 96','% 64').replaceAll('8u*cell','12u*cell').replaceAll('8*cell','12*cell')
    .replaceAll('(21.,34.)','(14.,23.)')
  if(has('narrow')) text=text.replaceAll('1.35,1.6','1.65,1.9')
  if(has('mixed')) text=text.replaceAll('1.6666667','1.4')
  if(has('angle')) text=text.replaceAll('1.6666667','2.25')
  if(has('trim'))text=text.replaceAll('.94;', '.84;')
  files[key]=text
  return files
}

function motionCheck(files,mode) {
  const key='longpipe-webgpu.js'
  const tags=new Set(mode.split('-'))
  let s=files[key]
  if(tags.has('tight'))s=s.replace('zone/.34','zone/.215')
  if(tags.has('tight2'))s=s.replace('zone/.34','zone/.115')
  if(tags.has('trimedge'))s=s.replace('let stable = (1.-smoothstep(.75,3.,shift))',
    'let spatial = dot(filtered - local,luma);\n      let stable = (1.-smoothstep(.65,2.5,max(shift,spatial*spatial/(2.2*ss.x))))')
  if(tags.has('anchored'))s=s.replace('let stable = (1.-smoothstep(.75,3.,shift))',
    'let stable = (1.-smoothstep(.75,3.,shift))*(1.-smoothstep(.0004,.0025,meanY))')
  if(tags.has('trimdark'))s=s.replace('let wt = .66 * stable;', 'let wt = .66 * stable*(1.-.52*smoothstep(.00038,.001,ss.x));')
  if(tags.has('softcap'))s=s.replace('let wt = .66 * stable;', 'let wt = .60 * stable;')
  if(tags.has('halfhist'))s=s.replace('let wt = .66 * stable;', 'let wt = .53 * stable;')
  files[key]=s
  return files
}

// Only a single covered fragment accesses a cell. Keep one 32-bit word
// per pixel rather than reading one surface and rendering another.
function inplace(files) {
  const k='longpipe-webgpu.js'
  let s=files[k]
  const swap=(a,b)=>{
    if(!s.includes(a))throw Error('Missing history hook '+a)
    s=s.replace(a,()=>b)
  }
  swap('var previousColor: texture_2d<f32>;', 'var<storage,read_write> previousColor: array<u32>;')
  swap(' @location(1) prior: vec4f','')
  swap('let old = textureLoad(previousColor,vec2u(p.xy),0);',
    'let cell=u32(p.y)*u32(size.x)+u32(p.x);\n      let old = unpack4x8unorm(previousColor[cell]);')
  s=s.replace(/result.prior=(vec4f\(.+\));/,'previousColor[cell]=pack4x8unorm($1);')
  swap('code.includes("previousColor") ? [{format},{format:"rgba8unorm"}] : [{format}]','[{format}]')
  swap(",...(program===finish?[{view:views[index],clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}]:[])","")
  swap('let buffers, views','let saved')
  const a=s.indexOf('        buffers?.forEach')
  const b=s.indexOf('        return',a)
  if(a<0||b<0)throw Error('Missing surfaces')
  s=s.slice(0,a)+`        saved?.destroy()
        saved=device.createBuffer({size:4*w*h,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})
        entries.push({binding:3,resource:{buffer:saved}})
        finishGroups=[device.createBindGroup({layout:finish.getBindGroupLayout(0),entries})]
`+s.slice(b)
  swap('finishGroups[index], target','finishGroups[0], target')
  files[k]=s
  return files
}

function merged(files) {
  const key='longpipe-webgpu.js', file='longpipe-noise.js'
  const code=files[file]
  const end=code.indexOf('export const noiseGLSL')
  const detail=code.slice(0,end)
    .replace(/(fn cleanCamera\([^\n]+) -> vec3f/, '$1 -> vec4f')
    .replace('return rgb;', 'return vec4f(rgb,0.);')
    .replace(/return (rgb \+ vec3f\(dy[^;]+);/,'return vec4f($1,max(.004,dot(.25*(a+b+c+e),guide)));')
  files[file]=detail+code.slice(end)
  let s=files[key]
  const a=s.indexOf('let filtered = cleanCamera')
  const b=s.indexOf('let centerDiff = filtered',a)
  if(a<0||b<0)throw Error('Missing merged estimates')
  const skip = s.includes('previousColor[cell]') ?
    'previousColor[cell]=0u; return Output(vec4f(now*levels.rgb+levels.a,1.));' :
    'return Output(vec4f(now*levels.rgb+levels.a,1.),vec4f(0.));'
  s=s.slice(0,a)+`let estimate = cleanCamera(now,uv,grain);
      if(estimate.a==0.){${skip}}
      let filtered = estimate.rgb;
      let luma = vec3f(.299,.587,.114);
      `+s.slice(b)
  s=s.replaceAll('max(.004,dot(local,luma))','estimate.a').replaceAll('dot(local,luma)','estimate.a').replace('dot(filtered - local,luma)','dot(filtered,luma)-estimate.a')
  files[key]=s
  return files
}
