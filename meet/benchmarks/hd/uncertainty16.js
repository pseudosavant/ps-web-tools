// Generate a per-location risk score for the HD mask's opacity error.
// Evaluate at the coarse resolution or below. The input is (alpha, red, green, blue).
export function uncertaintyGLSL(fit) {
  const { rows, bias, radii, edge=0 } = fit
  if (!Array.isArray(radii) || !radii.length || radii.length > 3 ||
      !radii.every(n => Number.isInteger(n) && n >= 1 && n <= 128) ||
      !Number.isFinite(bias) || !Number.isFinite(edge) || (edge && radii.length!==3) ||
      !Array.isArray(rows) || ![8,12].includes(rows.length) ||
      rows.some(row => !Array.isArray(row) || row.length !== (radii.length+1)*4+2 ||
        !row.every(Number.isFinite))) throw Error('Invalid uncertainty fit')
  const fmt = n => n.toFixed(9)
  const stages = rows.map(row => {
    const taps = Array.from({length:radii.length+1}, (_,i) =>
      'dot(f'+i+',vec4('+row.slice(4*i,4*i+4).map(fmt).join(',')+'))')
    return 'z += '+fmt(row.at(-1))+' * max(0., '+fmt(row.at(-2))+' + '+taps.join(' + ')+');'
  })
  return `
    vec4 ring16(highp sampler2D field, ivec2 pos, ivec2 last, vec4 center, int radius) {
      float total = 0., peak = 0., weighted = 0., sum = 0., energy = 0.;
      for (int i=0; i<4; i++) {
        ivec2 d = i<2 ? ivec2(radius,0) : ivec2(0,radius);
        vec4 v = texelFetch(field, clamp(pos + ((i&1)==0 ? d : -d), ivec2(0), last), 0);
        vec3 diff = v.gba - center.gba;
        float power = dot(diff,diff);
        float delta = v.r - center.r;
        float w = 1./(1.+48.*power);
        total += delta;
        peak = max(peak,abs(delta));
        weighted += w*delta;
        sum += w;
        energy += power;
      }
      return vec4(total*.25,peak,weighted/sum,min(1.,energy));
    }
    float uncertainty16(highp sampler2D field, vec2 xy) {
      ivec2 size = textureSize(field,0);
      ivec2 pos = clamp(ivec2(xy*vec2(size)),ivec2(0),size-1);
      vec4 c = texelFetch(field,pos,0);
      vec2 p = (vec2(pos)+.5)/vec2(size);
      vec4 f0 = vec4(c.r,2.*min(c.r,1.-c.r),abs(2.*p.x-1.),p.y);
      ${radii.map((n,i) => 'vec4 f'+(i+1)+' = ring16(field,pos,size-1,c,'+n+');').join('\n      ')}
      float z = ${fmt(bias)};
      ${stages.join('\n      ')}
      float risk16 = 1./(1.+exp(-z));
      ${edge ? 'risk16 = min(1.,risk16 + '+fmt(edge)+'*(f0.y+.5*f1.y+.25*f2.y+.125*f3.y));' : ''}
      return risk16;
    }`
}
