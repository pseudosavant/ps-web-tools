// CPU fit in pyramid15.py. Uncertain fragments use radii in coarse texels.
// All high-frequency observations come from the current camera frame.
export function pyramidGLSL({rows,bias}) {
  const count = rows?.[0]?.length - 2
  if (![8,16].includes(count) || ![8,16,24].includes(rows.length) ||
      !Number.isFinite(bias) || rows.some(row=>row.length!==count+2 || !row.every(Number.isFinite))) {
    throw Error('Invalid pyramid coefficients')
  }
  const f = n=>n.toFixed(8)
  const layers = rows.map(row=>{
    const terms = Array.from({length:count/4},(_,i)=>
      'dot(t'+i+',vec4('+row.slice(i*4,i*4+4).map(f).join(',')+'))')
    return 'z += '+f(row[count+1])+' * max(0., '+f(row[count])+' + '+terms.join(' + ')+');'
  })
  return `
    vec4 probe(vec2 p, vec3 color, float a, vec2 offset) {
      vec3 cov = vec3(0.), avg = vec3(0.);
      float spanMin = 1., spanMax = 0., sum = 0., total = 0.;
      float energy = 0., weighted = 0.;
      for (int i=0; i<4; ++i) {
        vec2 delta = i<2 ? vec2(offset.x,0.) : vec2(0.,offset.y);
        vec4 v = textureLod(matte,p+((i&1)==0?delta:-delta),0.);
        vec3 diff = v.gba-color;
        float d = dot(diff,diff), weight = 1./(.005+d);
        sum += weight;
        weighted += v.r*weight;
        spanMin = min(spanMin,v.r);
        spanMax = max(spanMax,v.r);
        cov += v.r*diff;
        total += v.r;
        avg += diff;
        energy += d;
      }
      avg *= .25;
      total *= .25;
      float project = -dot(.25*cov-avg*total,avg)/(.004+.25*energy-dot(avg,avg));
      return vec4(2.*(total-a),2.*(weighted/sum-a),clamp(project,-1.,1.),spanMax-spanMin);
    }
    float refineDetail(vec2 p, vec3 color, float a) {
      if (a<=.012 || a>=.988) return a;
      vec4 coarse = textureLod(matte,p,0.);
      vec3 diff = color-coarse.gba;
      vec4 t0 = vec4(2.*a-1.,4.*(a-coarse.r),min(16.*dot(diff,diff),1.),min(abs(dot(diff,vec3(2.))),1.));
      vec2 stepUV = 1./vec2(textureSize(matte,0));
      vec4 t1 = probe(p,color,a,1.5*stepUV);
      ${count===16 ? 'vec4 t2 = probe(p,color,a,3.75*stepUV); vec4 t3 = probe(p,color,a,10.*stepUV);' : ''}
      float z = ${f(bias)};
      ${layers.join('\n      ')}
      return clamp(a+1.8*(a-.012)*(.988-a)*clamp(z,-1.,1.),0.,1.);
    }`
}

// Resolve an intermediate guide at 1.5x network resolution. Sample
// the native camera once more for the final guided reconstruction.
export function makeLevel(gl,pass,target,width,height,guided,detail) {
  const w = Math.round(width*1.5), h = Math.round(height*1.5)
  const tex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D,tex)
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA16F,w,h)
  const level = target(gl,tex,w,h)
  const shader = pass(gl,`
    ${guided}
    ${detail}
    void main() {
      vec3 color = textureLod(source,uv,0.).rgb;
      float a = textureLod(matte,uv,0.).r;
      if (a>0. && a<1.) a = refineDetail(uv,color,clamp(guided(uv,color),0.,1.));
      result = vec4(a,color);
    }`)
  return (source,matte)=>{
    shader.draw(level,source,matte)
    return tex
  }
}
