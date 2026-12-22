// Candidate changes to the WebGL compositor, applied only by the lab.
// Combine independent options with '+' to measure their interactions.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Always compare with the pre-optimization release even when the current
// application already contains one of these changes.
export function beta14WebGL() {
  const commit = '3ae27fb0fd24a894a89354e22ae773b8b7b35761'
  const cwd = fileURLToPath(new URL('../../',import.meta.url))
  return execFileSync('git', ['show',commit+':meet/longpipe-webgl.js'], {encoding:'utf8',cwd})
}

const quad = `
        vec4 tl = texelFetch(matte, clamp(lo, ivec2(0), last), 0);
        vec4 tr = texelFetch(matte, clamp(lo + ivec2(1,0), ivec2(0), last), 0);
        vec4 bl = texelFetch(matte, clamp(lo + ivec2(0,1), ivec2(0), last), 0);
        vec4 br = texelFetch(matte, clamp(lo + ivec2(1,1), ivec2(0), last), 0);
        vec4 alpha = vec4(tl.r, tr.r, bl.r, br.r);
        vec3 a = tl.gba - rgb, b = tr.gba - rgb, c = bl.gba - rgb, d = br.gba - rgb;
        vec4 distance2 = vec4(dot(a,a),dot(b,b),dot(c,c),dot(d,d));
        vec2 g = 1. - f;
        vec4 weights = vec4(g.x,f.x,g.x,f.x) * vec4(g.yy,f.yy) / (1. + 45. * distance2);
        return dot(weights, alpha) / dot(weights, vec4(1.));`

// A separate pair of smaller targets for large blur radii. Split off an
// exact 2x2 box average after foreground exclusion so no raw pixels bleed in.
function pyramid(source) {
  return source.replace('let a, b, sigma', `let a, b, lowA, lowB, sigma
  const reduce = pass(gl, 'void main() { result = texture(source, uv); }')`)
    .replace('[a, b]', '[a, b, lowA, lowB]')
    .replace('const buffer = () => {','const buffer = (w,h) => {')
    .replace(/a = buffer\(\)\s+b = buffer\(\)/, `a = buffer(w,h)
      b = buffer(w,h)
      lowA = buffer(Math.ceil(w/2),Math.ceil(h/2))
      lowB = buffer(lowA.w,lowA.h)`)
    .replace('gl.useProgram(blur.program)','')
    .replace('const radius = Math.max', 'let radius = Math.max')
    .replace('if (radius !== sigma)',`let v = a, t = b
    if (radius >= 3.5) {
      v = lowA
      t = lowB
      reduce.draw(v,a.texture)
      radius = Math.sqrt(radius * radius - .5) * .5
    }
    gl.useProgram(blur.program)
    if (radius !== sigma)`)
    .replace('1 / w, 0','1 / v.w, 0')
    .replace('0, 1 / h','0, 1 / v.h')
    .replace('blur.draw(b, a.texture','blur.draw(t, v.texture')
    .replace('blur.draw(a, b.texture','blur.draw(v, t.texture')
    .replace('return a.texture','return v.texture')
}

function fixed(source) {
  const taps = Array.from({length:12},(_,i)=>`
        if (kernel[0].y >= ${i+1}.) {
          vec2 delta = radius * kernel[${i+1}].y * direction;
          color += (textureLod(source, uv + delta, 0.) + textureLod(source, uv - delta, 0.)) * kernel[${i+1}].x;
        }`).join('')
  return source.replace(/for \(int i = 1; i <= int\(kernel\[0\].y\); i\+\+\) \{[\s\S]*?\}/,taps)
}

export function transform(source,variant='base') {
  for(const option of variant.split('+')) {
    const old = source
    if (option === 'base') continue
    if (option === 'static') source = fixed(source)
    if (option === 'pyramid') source = pyramid(source)
    if (option === 'quad') source = source.replace(/\s+vec2 acc = vec2\(0\.\);[\s\S]*?return acc.x \/ acc.y;/,quad)
    if (option === 'flat') source = source.replace('vec3 a = tl.gba',`if (all(equal(alpha, alpha.xxxx))) return alpha.x;
        vec3 a = tl.gba`)
    if (option === 'skip' || option === 'exact') {
      const threshold = option === 'skip' ? '.00025' : '0.'
      source = source.replace('float a = refineDetail(p, rgb, clamp(guided(p, rgb), 0., 1.));',`float a = textureLod(matte, p, 0.).r;
        if (a > ${threshold} && a < 1. - ${threshold}) {
          a = refineDetail(p, rgb, clamp(guided(p, rgb), 0., 1.));
        }`)
    }
    if (option === 'poly') {
      source=source.replace('pow((c+.055)/1.055,vec3(2.4))',
        '(((((.05450356*c - .22580983)*c + .59513759)*c + .54640613)*c + .02869998)*c + .00109467)')
        .replace('return mix(1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,',
          'vec3 s = sqrt(sqrt(max(c,vec3(0.)))); return mix(((((.07476337*s - .31778345)*s + 1.1057314)*s + .20286757)*s - .06553539),')
    }
    if (option === 'solid') source=source.replace('bg.rgb /= max(bg.a, .0001);',`if (a >= 1.) { result = vec4(rgb, 1.); return; }
          bg.rgb /= max(bg.a, .0001);
          if (a <= 0.) { result = vec4(encodeSRGB(bg.rgb), 1.); return; }`)
    if (source === old) throw Error('Unknown or obsolete blur substitution '+option)
  }
  return source
}
