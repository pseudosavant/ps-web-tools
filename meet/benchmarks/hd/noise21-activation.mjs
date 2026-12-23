// Local lab substitutions. Never write injected sources into the meeting.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {profile21} from './noise21-filter.js'

const release='b671fbf8d15fb011d8e19e71c3b28ec542d59d89'
const cache=new Map()
export function pinned(file) {
  assert.match(file,/^(?:longpipe-[\w-]+|background-[\w-]+|mobile|video-quality|benchmarks\/hd\/receiver19)\.js$/)
  if(!cache.has(file)) cache.set(file,execFileSync('git',['show',release+':meet/'+file],{
    encoding:'utf8',cwd:fileURLToPath(new URL('../../',import.meta.url))
  }))
  return cache.get(file)
}

export function inject21(api,profile='stock',count=64,source=pinned('longpipe-'+api+'.js')) {
  if(profile==='stock') return source
  const {vertex,fragment,before,call,gradient}=profile21(api,profile,count)
  function replace(a,b){
    assert.equal(source.split(a).length,2,'Expected exactly one '+a)
    source=source.replace(a,()=>b)
  }
  if(api==='webgpu'){
    const start=source.indexOf('function composite(useBlur, adjustMotion)')
    const end=source.indexOf('export async function createGpuEffect(settings)')
    assert.ok(start>0 && end>start)
    const prefix=source.slice(0,start),suffix=source.slice(end)
    source=source.slice(start,end)
    replace('return `${plane}','return `'+vertex)
    replace('${detailWGSL}','${detailWGSL}\n'+fragment)
    replace('@fragment fn fs(@builtin(position) p: vec4f)',
      '@fragment fn fs(@builtin(position) p: vec4f,@location(0) @interpolate(flat) grain:f32)')
    replace('let uv = p.xy / size;${endpoints}','let uv = p.xy / size;\n      '+before+'${endpoints}')
    replace('return vec4f(textureLoad(camera, vec2u(p.xy), 0).rgb, 1.);',
      'let original = textureLoad(camera, vec2u(p.xy), 0).rgb;\n        return vec4f('+call+', 1.);')
    // Weighted alpha can round just below one, even on a solid matte.
    // Use the same saturated-patch test for replacement and blur.
    const patch=source.indexOf('let dim = vec2f(textureDimensions(mask));')
    const zero=source.indexOf('if (all(corners == vec4f(0.)))')
    const one=source.indexOf('if (all(corners == vec4f(1.)))')
    const endPoint=source.indexOf("` : ''\n  const background")
    assert.ok(patch>0 && zero>patch && one>zero && endPoint>one)
    const opaque=source.slice(patch,zero)+source.slice(one,endPoint)
    replace("` : ''\n  const background","` : `"+opaque+"`\n  const background")
    source=prefix+source+suffix
  } else {
    replace('function pass(gl, code) {','function pass(gl, code, vs = vertex) {')
    replace('attach(gl.VERTEX_SHADER, vertex)','attach(gl.VERTEX_SHADER, vs)')
    replace('${detailGLSL}','${detailGLSL}\n'+fragment)
    replace('float a = textureLod(matte, p, 0.).r;',gradient?before+'\n        float a = maskValue.r;':'float a = textureLod(matte, p, 0.).r;')
    replace('if (a >= 1.) { result = vec4(rgb, 1.); return; }','if (a >= 1.) { result = vec4('+call+', 1.); return; }')
    replace('bg.rgb = mix(vec3(49.,67.,94.)/255., bg.rgb, bg.a);',
      'if (a >= 1.) { result = vec4('+call+', 1.); return; }\n          bg.rgb = mix(vec3(49.,67.,94.)/255., bg.rgb, bg.a);')
    replace("}`)\n    const crop = finish.uniform('crop')","}`, `"+vertex+"`)\n    const crop = finish.uniform('crop')")
  }
  return source
}
