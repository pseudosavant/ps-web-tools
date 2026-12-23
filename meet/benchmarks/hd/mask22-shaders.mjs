// The two texture reads already exist in the shipped motion shader. The
// alternative estimates how much of an opacity transition is still ahead.
// Pull only faint, near-endpoint haze toward the nearest endpoint.
export function gate(name, gain, floor, limit, trim, radius, style) {
  const v=x=>x.toFixed(4)
  const ramp=style==='quiet'?'1. - w':style==='soft'?'1. - smoothstep(.025, .18, abs(delta.r))':'1.'
  const source=`  fn ${name}(uv: vec2f, a: f32) -> f32 {
    if (recent <= 0. || a <= 0. || a >= 1.) { return a; }
    let delta = textureSampleLevel(mask, linear, uv, 0.) - textureSampleLevel(earlier, linear, uv, 0.);
    let d = abs(delta.gba);
    let w = smoothstep(.0125, .075, max(d.x, max(d.y, d.z)));
    let left = select(a, 1. - a, delta.r > 0.);
    let gain = ${v(floor)} + ${v(gain)} * smoothstep(.08, .70, left);
    let advance = w * clamp(delta.r, -${v(limit)}, ${v(limit)}) * gain;
    let stable = (1. - w) * (1. - smoothstep(.1, .4, abs(delta.r)));
    let hold = stable * clamp(delta.r, -.20, .20);
    let moved = clamp(a + advance - .40 * hold, 0., 1.);
    let value = ${style==='ends'?'moved':'a'};
    let fade = 1. - smoothstep(0., ${v(radius)}, min(value, 1. - value));
    let pull = ${v(trim)} * fade * (${ramp}) * (round(value) - value);
    return clamp(moved + pull, 0., 1.);
  }`
  return {name,source}
}

export function alternatives(mode) {
  if(mode==='sample')return []
  if(!['dev','test','all'].includes(mode))throw Error('Unexpected mode')
  return [gate('trim60',.60,.25,.21,.83,.22,'ends'),gate('trim80',.80,.25,.16,.83,.22,'ends')]
}
