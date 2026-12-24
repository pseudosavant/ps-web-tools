// Compare changes to just the image-only work. This test keeps the
// actual camera import, presentation and history textures in use.
import { change } from './profile18.mjs'

export function kernel27(mode, asset) {
  const flags = new Set(mode.split('-'))
  const gpu = 'longpipe-webgpu.js', filters = 'longpipe-noise.js'
  let code = asset(gpu).replaceAll('\r\n', '\n')
  const body = asset(filters).replaceAll('\r\n', '\n')
  let s = body.slice(0,body.indexOf('export const noiseGLSL'))
  const swap = (a,b) => { s=change(s,a,b) }
  const stage = (a,b) => { code=change(code,a,b) }
  const remove = (a,b,value='') => {
    const i=s.indexOf(a), j=s.indexOf(b,i+1)
    if(i<0||j<0) throw Error('Missing shader range '+a)
    s=s.slice(0,i)+value+s.slice(j)
  }
  if (flags.has('lift')) {
    // Carry two flat per-frame parameters. The vertex shader is invoked
    // three times instead of once per pixel. Preserve the two gates.
    swap('grain: vec2f\n    }','grain: vec4f,\n      @location(1) @interpolate(flat) timeFactors: vec4f\n    }')
    const match = name => s.match(new RegExp('let '+name+' = [^;]+;','g'))
    const [gate,timeGate]=match('gate')
    const [sigma]=match('sigma'), [scale]=match('scale')
    swap(gate,'let gate = values.xy;')
    swap(sigma,'let varianceXY = values.zw;')
    swap('let variance = sigma.x*sigma.x;', 'let variance = varianceXY.x;')
    swap('let varC = sigma.y*sigma.y;', 'let varC = varianceXY.y;')
    swap('grain: vec2f) -> vec4f', 'values: vec4f) -> vec4f')
    swap(timeGate,'let gate = timeFactors.xy;')
    swap(scale,'let inv = timeFactors.zw;')
    swap('let variance = scale*scale;', '')
    swap('dy*dy/variance.x', 'dy*dy*inv.x')
    swap('dot(colorChange, colorChange)/variance.y','dot(colorChange, colorChange)*inv.y')
    swap('surrounding*surrounding/(.215*variance.x)','surrounding*surrounding*inv.x/.215')
    swap('detail*detail/(2.2*variance.x)','detail*detail*inv.x/2.2')
    swap('old: vec4f, grain: vec2f','old: vec4f, timeFactors: vec4f')
    swap('return Field(pos, disturbance());',`let grain = disturbance();
      ${gate}
      ${sigma}
      ${timeGate.replace('gate','timeGate')}
      ${scale}
      return Field(pos, vec4f(gate, sigma*sigma), vec4f(timeGate, 1./(scale*scale)));`)
    code=code.replaceAll('@interpolate(flat) grain: vec2f',
      '@interpolate(flat) grain: vec4f, @location(1) @interpolate(flat) timeFactors: vec4f')
    stage('stabilize(now, estimate, saved, grain)','stabilize(now, estimate, saved, timeFactors)')
  }
  if (flags.has('affine')) {
    // Reuse the mean luma and its difference from the center.
    swap('let key = max(.004, dot(.25*(a+b+c+e), guide));',
      'let key = max(.004, .5*(bend.x+bend.y)+dot(rgb, guide));')
    swap('let colorChange = center - dy;', '')
    swap('dot(colorChange, colorChange)','(dot(center, center)+dy*(3.*dy-2.*(center.x+center.y+center.z)))')
  }
  if (flags.has('half')) {
    // Restrict 16-bit math to local RGB differences. Keep gradients,
    // divisions, small noise variances and output levels in f32.
    swap('struct Field {','enable f16;\n    struct Field {')
    for (const name of 'abcefghi') {
      const old = s.match(new RegExp('let '+name+' = textureSampleLevel[^;]+;'))[0]
      swap(old,old.replace('= texture','= vec3h(texture').replace('rgb;','rgb);'))
    }
    swap('let guide = vec3f(.299, .587, .114);','let guide = vec3h(.299, .587, .114);\n      let center = vec3h(rgb);')
    swap('.5*(a+b)-rgb;', '.5*(a+b)-center;')
    swap('.5*(c+e)-rgb;', '.5*(c+e)-center;')
    swap('vec2f(dot(a-b, guide), dot(c-e, guide))', 'vec2f(vec2h(dot(a-b, guide), dot(c-e, guide)))')
    swap('vec2f(dot(x, guide), dot(y, guide))', 'vec2f(vec2h(dot(x, guide), dot(y, guide)))')
    swap('dot(.25*(a+b+c+e), guide)', 'f32(dot(.25*(a+b+c+e), guide))')
    swap('.25*(f+g+h+i)-rgb', '.25*(f+g+h+i)-center')
    swap('offset - vec3f(dot(offset, guide))','vec3f(offset - vec3h(dot(offset, guide)))')
  }
  if (flags.has('pair')) {
    remove('let h = textureSampleLevel','let chroma =',`let offset = mix(.5*(f+g)-rgb, .5*(x+y), .45);
      `)
  }
  if (flags.has('linear')) {
    // Load the bounded history while the eight neighboring samples are
    // in flight. A zero key suppresses it on new sequences.
    swap('if (old.a == 0.) { return estimate.rgb; }','')
    swap('let stable = 1.-smoothstep','let stable = select(0., 1.-smoothstep')
    const smooth=s.match(/let stable = [^;]+;/)[0]
    swap(smooth,smooth.slice(0,-1)+', old.a > 0.);')
    const old='      let saved = textureLoad(prior, vec2u(p.xy), 0);'
    stage(old+'\n','')
    stage('      let estimate = cleanCamera(now,',old+'\n      let estimate = cleanCamera(now,')
  }
  if (flags.has('quad')) {
    // Reuse the four directional samples for color. Avoid any wide
    // texture fetches if temporal feedback can compensate for the radius.
    remove('let p1 = (u+v)', 'let chroma =', 'let offset = .5*(x+y);\n      ')
  }
  if (flags.has('tilted')) {
    swap('vec2f(d.x, 0.);','vec2f(d.x, d.y/3.);')
    swap('vec2f(0., d.y);','vec2f(-d.x/3., d.y);')
  }
  if (flags.has('far')) swap('1.5/vec2f(textureDimensions(camera))','2.5/vec2f(textureDimensions(camera))')
  if (flags.has('balance')) {
    swap('let current = mix(estimate.rgb, now, .45*stable);',`let current = estimate.rgb + vec3f(dot(now-estimate.rgb,luma)*.45*stable);`)
    swap('.66*stable*(gate.y*change + (gate.x-gate.y)*dot(change, luma))',
      'stable*(.75*gate.y*change + (.66*gate.x-.75*gate.y)*dot(change, luma))')
  }
  if (flags.has('simple')) {
    // Use the same threshold for the history and the spatial filter.
    swap('let gate = smoothstep(vec2f(1.2, 1.6)/255., vec2f(3.4, 3.)/255., grain);',
      'let gate = smoothstep(vec2f(1.35, 1.6)/255., vec2f(3.3, 2.8)/255., grain);')
    swap('let normalized = turn + vec2f(1.1*variance);','let normalized = turn + vec2f(.5*variance);')
    swap('let w = normalized*normalized;','let w = normalized;')
  }
  if (flags.has('broad')) {
    // The four wider samples are already available. In a flat patch,
    // let them contribute to the brightness level as well as color.
    const limit=flags.has('hard') ? '1.1, 3.2' : flags.has('soft') ? '.65, 1.9' : '1.35, 5.2'
    const amount=flags.has('strong')?'.80':flags.has('light')?'.35':'.58'
    const power=flags.has('two')?'2.6':'1.15'
    const weight=flags.has('line') ? 'min(turn.x,turn.y) + .55*abs(turn.x-turn.y)' : 'max(turn.x,turn.y)'
    swap('let chroma = offset - vec3f(dot(offset, guide));',`let wideLuma = dot(offset, guide);
      let chroma = offset - vec3f(wideLuma);
      let curvature = wideLuma - .5*(bend.x+bend.y);
      let energy = max(${weight}, ${power}*curvature*curvature);
      let flatness = 1.-smoothstep(${limit}, energy/variance);
      let outY = mix(dy, .92*wideLuma, ${amount}*flatness);`)
    swap('let resultColor = base + chroma*edge*weight*gate.y*.94;',
      'let resultColor = rgb + vec3f(outY*gate.x) + chroma*edge*weight*gate.y*.94;')
  }
  if (flags.has('radius')) {
    s=s.replaceAll('1.6666667;', '2.3333333;')
  }
  if (flags.has('direction')) {
    swap('let w = normalized*normalized;', 'let w = normalized*normalized*normalized;')
  }
  if (flags.has('noise')) {
    swap('1.1*variance','1.8*variance')
    swap('1.7*variance, 6.*variance','2.4*variance, 8.*variance')
  }
  if (flags.has('stencil')) {
    swap('vec2f(d.x, 0.);','vec2f(d.x, d.y*.1);')
    swap('vec2f(0., d.y);','vec2f(-d.x*.1, d.y);')
  }
  if (flags.has('lock')) {
    const weight=flags.has('low')?'2.2':flags.has('high')?'6.':'3.8'
    swap('let flatness = 1.-smoothstep',`let line = bend.x-bend.y;
      let guarded = max(energy,${weight}*line*line);
      let flatness = 1.-smoothstep`)
    swap('energy/variance);','guarded/variance);')
  }
  if (flags.has('axis')) {
    const scale=flags.has('high')?'10.':flags.has('low')?'4.':'6.'
    swap('let outY = mix(dy, .92*wideLuma,',`let line = max(0., 1.-${scale}*(axisY-.5)*(axisY-.5));
      let outY = mix(dy, .92*wideLuma,`)
    swap('*flatness);','*flatness*line);')
  }
  if (flags.has('sharper')) {
    swap('let normalized = turn + vec2f(1.1*variance);','let normalized = turn + vec2f(.65*variance);')
  }
  if (flags.has('edge')) {
    swap('let energy = max(', 'let energy = max(1.8*max(turn.x,turn.y), max(')
    swap('curvature*curvature);','curvature*curvature));')
  }
  if (flags.has('accent')) {
    // A flat line has one quiet and one noisy axis. Restore some of the
    // center in that case. Use the same observations as the wide filter.
    const factor=flags.has('more')?'.5':flags.has('less')?'.17':'.32'
    swap('let outY = mix(dy, .92*wideLuma,',`let accent = ${factor}*smoothstep(.6*variance, 2.1*variance, line*line);
      let outY = mix(dy*(1.-accent), .92*wideLuma,`)
  }
  if (flags.has('difference')) {
    swap('let energy = max(max(turn.x,turn.y),','let energy = max(.72*max(turn.x,turn.y),')
    swap('let line = bend.x-bend.y;',`let line = (bend.x-bend.y) * min(1., abs(curvature)*inverseSqrt(.72*variance));`)
  }
  if (flags.has('slope')) {
    // Faint oscillating stripes have curvature without an appreciable
    // change across the whole neighborhood.
    swap('let guarded = max(energy,',`let sides = .25*dot(delta, delta);
      let oriented = max(0., line*line-sides);
      let guarded = max(energy,`)
    swap('*line*line);', '*oriented);')
    swap('let outY = mix(dy, .92*wideLuma,',`let detail = smoothstep(.4*variance, 1.6*variance, oriented);
      let outY = mix(dy*(1.-.4*detail), .92*wideLuma,`)
  }
  if (flags.has('stretch')) {
    s=s.replaceAll('1.6666667;', '2.;')
  }
  if (flags.has('color')) {
    swap('.5*(x+y), .25);','.5*(x+y), .13);')
    swap('chroma*edge*weight*gate.y*.94;', 'chroma*edge*weight*gate.y*.985;')
  }
  // Shorter offsets can detect oscillation close to the pixel grid.
  // Change only the four axis taps. Leave color sampling at 2.5 pixels.
  for(const [label, distance] of [['near',1],['mid',1.25],['inside',.875],['quarter',1.125]]) {
    if(!flags.has(label)) continue
    swap('let d = 1.5/vec2f', 'let d = '+distance.toFixed(3)+'/vec2f')
    s=s.replaceAll('1.6666667;', (2.5/distance).toFixed(7)+';')
  }
  if(flags.has('match')) {
    // Restore the approximate variance of an averaged pair at each axis.
    swap('let turn = .45*delta*delta + .72*bend*bend;', 'let turn = .26*delta*delta + .62*bend*bend;')
    swap('let guarded = max(energy,3.8*line*line);','let guarded = max(energy,2.25*line*line);')
    swap('smoothstep(.6*variance, 2.1*variance, line*line)', 'smoothstep(1.*variance, 3.5*variance, line*line)')
  }
  if(flags.has('point')) {
    // Texel loads can replace bilinear samples exactly at unit distance.
    const names=['a','b','c','e']
    const destination=['vec2u(max(p.x,1u)-1u,p.y)','vec2u(min(p.x+1u,sz.x-1u),p.y)',
      'vec2u(p.x,max(p.y,1u)-1u)','vec2u(p.x,min(p.y+1u,sz.y-1u))']
    const replacement = names.map((key,i)=>'let '+key+' = textureLoad(camera, '+destination[i]+', 0).rgb;').join('\n      ')
    remove('let a = textureSampleLevel(camera, linear, uv-u','let guide = vec3f',
      'let sz = textureDimensions(camera);\n      let p = vec2u(uv*vec2f(sz));\n      '+replacement+'\n      ')
  }
  // Express energy in noise units. This makes every smoothstep use
  // constant limits and moves the reciprocal up to the three vertices.
  if(flags.has('units')) {
    swap('vec4f(gate, sigma*sigma)', 'vec4f(gate, 1./(sigma*sigma))')
    swap('let varianceXY = values.zw;', 'let inv = values.zw;')
    swap('let turn = .45*delta*delta + .72*bend*bend;', 'let turn = (.45*delta*delta + .72*bend*bend)*inv.x;')
    swap('let variance = varianceXY.x;', '')
    swap('vec2f(1.1*variance)', 'vec2f(1.1)')
    swap('1.7*variance, 6.*variance', '1.7, 6.')
    swap('1.15*curvature*curvature', '1.15*curvature*curvature*inv.x')
    swap('let guarded = max(energy,3.8*line*line);', 'let detail = line*line*inv.x;\n      let guarded = max(energy, 3.8*detail);')
    swap('guarded/variance','guarded')
    swap('.6*variance, 2.1*variance, line*line', '.6, 2.1, detail')
    swap('let varC = varianceXY.y;', '')
    swap('6.*varC, 25.*varC, dot(chroma, chroma)', '6., 25., dot(chroma, chroma)*inv.y')
    swap('8.*variance, 40.*variance', '8., 40.')
  }
  if(flags.has('ahead')) {
    const from=s.indexOf('let p1 = (u+v)'), to=s.indexOf('let offset = mix',from)
    if(from<0||to<0)throw Error('No color taps')
    const taps=s.slice(from,to)
    s=s.slice(0,from)+s.slice(to)
    swap('let x = .5*(a+b)-rgb;', taps+'let x = .5*(a+b)-rgb;')
  }
  if(flags.has('select')) {
    swap('if (gate.y <= 0.) { return vec4f(base, key); }','')
    swap('vec4f(resultColor, key)', 'vec4f(select(resultColor,base,gate.y<=0.), key)')
  }
  if(flags.has('corners')) {
    // Expose the 2.5 pixel offsets explicitly so the compiler can issue
    // the wide and narrow texture samples together.
    swap('let d = 1.5/vec2f(textureDimensions(camera));', 'let step = 1./vec2f(textureDimensions(camera));\n      let d = 1.5*step;')
    swap('let p1 = (u+v)*1.6666667;', 'let p1 = 2.5*step;')
    swap('let p2 = (u-v)*1.6666667;', 'let p2 = vec2f(2.5,-2.5)*step;')
  }
  if (flags.has('safe')) {
    swap('surrounding*surrounding/(.215*variance.x)','surrounding*surrounding/(.14*variance.x)')
    swap('detail*detail/(2.2*variance.x)','detail*detail/(1.65*variance.x)')
  }
  if (flags.has('guard')) {
    // A large change in the center but not in the surroundings can be
    // a moving eyelash or fine text. Prefer the new center in that case.
    swap('max(.33*difference,', 'max(max(.33*difference, .32*(dy-surrounding)*(dy-surrounding)/variance.x),')
  }
  return {[gpu]:code, [filters]:s+body.slice(body.indexOf('export const noiseGLSL'))}
}
