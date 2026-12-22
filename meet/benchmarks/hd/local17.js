// Experimental correction on the current full-resolution RGB pixel.
// The input a is the guided matte before the standard detail correction.
export function localShader17(fit, {gain=1,gate=1}={}) {
  const {rings,stats,extra,layers} = fit
  const valid = x => Number.isFinite(x) && Math.abs(x)<=100
  const bad = () => { throw Error('Invalid correction model') }
  if(![2,3,4].includes(rings) || ![4,8].includes(stats) || !valid(extra) || extra<0 || extra>1 ||
     !valid(fit.gate) || fit.gate<=0 || fit.gate>.3 || !Array.isArray(layers) ||
     ![2,3].includes(layers.length) || !valid(gain) || gain<0 || gain>3 ||
     !valid(gate) || gate<0 || gate>3) bad()
  let width = 4+rings*stats
  const f = n=>n.toFixed(9)
  const v = row=>'vec4('+row.map(f).join(',')+')'
  const blocks = []
  let previous = 'h0'
  for (const [i,{w,b}] of layers.entries()) {
    const last = i===layers.length-1
    if(!Array.isArray(w) || !Array.isArray(b) || !b.every(valid) ||
       b.length!==w.length || (last ? w.length!==1 : ![8,12,16,24].includes(w.length)) ||
       w.some(row=>!Array.isArray(row) || row.length!==width || !row.every(valid))) bad()
    const sums = w.map((row,j)=>{
      const terms = Array.from({length:width/4},(_,k)=>
        'dot('+previous+'_'+k+','+v(row.slice(4*k,4*k+4))+')')
      return '('+f(b[j])+') + '+terms.join(' + ')
    })
    previous='h'+(i+1)
    if (last) blocks.push('float z = '+sums[0]+';')
    else for(let k=0;k<sums.length/4;k++) {
      blocks.push('vec4 '+previous+'_'+k+' = max(vec4(0.),vec4('+sums.slice(4*k,4*k+4).join(',\n      ')+'));')
    }
    width=w.length
  }
  const radii = ['1.5','3.75','10.','26.'].slice(0,rings)
  const lo = fit.gate*gate
  const probes = radii.map((r,i)=>{
    const k = i*(stats/4)+1
    return 'vec4 h0_'+k+(stats===8?', h0_'+(k+1):'')+';\n      '+
      'ring17(p,rgb,a,stepUV*'+r+',h0_'+k+(stats===8?',h0_'+(k+1):'')+');\n      '+
      'span=max(span,h0_'+k+'.w);'
  }).join('\n      ')
  return `
    void ring17(vec2 p, vec3 rgb, float a, vec2 offset, out vec4 base${stats===8?', out vec4 fine':''}) {
      vec3 avg = vec3(0.), crossTerm = vec3(0.);
      float m=0., total=0., energy=0., weighted=0., lo=1., hi=0.;
      ${stats===8?'float total2=0., weighted2=0.;':''}
      for (int i=0;i<4;i++) {
        vec2 d = i<2 ? vec2(offset.x,0.) : vec2(0.,offset.y);
        vec4 value = textureLod(matte,p+((i&1)==0 ? d : -d),0.);
        vec3 diff = value.gba-rgb;
        float power = dot(diff,diff);
        float w = 1./(.005+power);
        avg += diff;
        crossTerm += diff*value.r;
        energy += power;
        total += w;
        weighted += w*value.r;
        lo = min(lo,value.r);
        hi = max(hi,value.r);
        m += value.r;
        ${stats===8?'total2 += w*w; weighted2 += w*w*value.r;':''}
      }
      m *= .25;
      avg *= .25;
      float variance = .25*energy-dot(avg,avg);
      float projection = -dot(.25*crossTerm-avg*m,avg)/(.004+variance);
      base = vec4(2.*(m-a),2.*(weighted/total-a),clamp(projection,-1.,1.),hi-lo);
      ${stats===8?`fine = vec4(2.*(weighted2/total2-weighted/total),clamp(10.*variance,0.,1.),
                  .00125*total,4.*(a-lo)*(hi-a));`:''}
    }
    float local17(vec2 p, vec3 rgb, float a, float risk) {
      ${lo>0?'if (risk<='+f(lo)+') return a;':''}
      vec4 raw = textureLod(matte,p,0.);
      vec3 diff = raw.gba-rgb;
      vec4 h0_0 = vec4(2.*a-1.,4.*(a-raw.r),min(16.*dot(diff,diff),1.),2.*risk);
      vec2 stepUV = 1./vec2(textureSize(matte,0));
      float span = 0.;
      ${probes}
      ${blocks.join('\n      ')}
      float bound = min(.62,1.85*a*(1.-a)+${f(extra)}*span);
      ${lo>0?'bound *= smoothstep('+f(lo)+','+f(2.5*lo)+',risk);':''}
      return clamp(a+${f(gain)}*bound*clamp(z,-1.,1.),0.,1.);
    }`
}
