// Compare final and intermediate XL tiles against the last release. Leave
// inference, input order, buffer sizes and accumulation order intact.
import {execFileSync} from 'node:child_process'
import {change} from './profile18.mjs'
const cache = new Map()
const base = '151a3e2c3ad3d5649308587eab446fb3ec8d22bf'
export function trials23(trial, flags) {
  for(const file of trial.keys()) {
    if(!cache.has(file))cache.set(file,execFileSync('git',['show',base+':meet/'+file],{encoding:'utf8'}))
    trial.set(file,cache.get(file))
  }
  const xl = 'longpipe-xl.js'
  for(const flag of flags) {
    if (flag === 'wide' || flag === 'fast') {
      const file = 'longpipe-webgpu.js'
      let s = change(trial.get(file), 'smoothstep(.0125, .075,', 'smoothstep(.0125, .100,')
      if (flag === 'wide') {
        s = change(s, '.25 + .60 * smoothstep', '.25 + smoothstep')
        s = change(s, 'clamp(delta.r, -.21, .21)', 'clamp(delta.r, -.17, .17)')
        s = change(s, 'smoothstep(0., .22, min(moved', 'smoothstep(0., .29, min(moved')
      } else s = change(s, '.25 + .60 * smoothstep', '.25 + .80 * smoothstep')
      trial.set(file,s)
      flags.delete(flag)
      continue
    }
    if (['cacheBoth','cacheMid','cacheEnd','halfMath'].includes(flag)) {
      const source=trial.get(xl)
      const begin=source.indexOf('          let p = pos/2u;')
      const end=source.indexOf('          let pixel =',begin)
      if (begin<0||end<begin) throw Error('Missing upsampling code')
      const original=source.slice(begin,end)
      if(flag==='halfMath'){
        trial.set(xl,change(source,original,original.replaceAll('vec2f(src','vec2h(src')))
      } else {
        const enabled=flag==='cacheBoth'?'true':flag==='cacheMid'?'intermediate':'!intermediate'
        let s=change(source,'  const pitch = dx + 2, n = pitch * (dy + 2)',
          '  const cacheTile = '+enabled+', stride = dx/2+2, size = stride*(dy/2+2)\n  const pitch = dx + 2, n = pitch * (dy + 2)')
        s=change(s,'    var<workgroup> tile:',"    ${cacheTile?'var<workgroup> lowTile:array<vec2h,'+size+'>;':''}\n    var<workgroup> tile:")
        s=change(s,'      for (var i=lane.y*16u+lane.x;',[
          '      ${cacheTile?`',
          '      for (var j=lane.y*16u+lane.x;j<${size}u;j+=${16*dy}u) {',
          '        let t = vec2i(anchor/2u+vec2u(j%${stride}u,j/${stride}u))-vec2i(1);',
          '        let b = vec2u(clamp(t,vec2i(0),vec2i(${w/2-1},${h/2-1})));',
          '        lowTile[j]=src[b.y*${w/2}u+b.x];',
          '      }',
          "      workgroupBarrier();`:''}",
          '      for (var i=lane.y*16u+lane.x;'
        ].join('\n'))
        s=change(s,original,[
          '          ${cacheTile?`',
          '          let local = vec2u(i%${pitch}u,i/${pitch}u);',
          '          let p = (local+vec2u(1))/2u;',
          '          let q = p+vec2u(1)-2u*(local%2u);',
          '          let top = .75*vec2f(lowTile[p.y*${stride}u+p.x])+.25*vec2f(lowTile[p.y*${stride}u+q.x]);',
          '          let bottom = .75*vec2f(lowTile[q.y*${stride}u+p.x])+.25*vec2f(lowTile[q.y*${stride}u+q.x]);',
          '          tile[i] = vec2h(.75*top+.25*bottom);',
          '          `:`'+original+'`}'
        ].join('\n')+'\n')
        trial.set(xl,s)
      }
      flags.delete(flag)
      continue
    }
    const block = /^(mid|end)(1|2|4)x(8|16|32|64)x(1|2|4|8|16)$/.exec(flag)
    if (!block) continue
    const [,layer,lanes,x,y] = block
    if (+x * +y > 256 || +x * +lanes > 64 || (+x * +lanes + 2) * (+y + 2) * 12 > 16384) throw Error(flag)
    const pick = (old, next) => layer==='mid' ? next+' : '+old.split(' : ')[1] : old.split(' : ')[0]+' : '+next
    let s=change(trial.get(xl),'const lanes = intermediate ? 1 : 4, dx = 16 * lanes, dy = intermediate ? 16 : 8',
      'const lanes = intermediate ? '+pick('1 : 4',lanes)+', sx = intermediate ? '+pick('16 : 16',x)+
      ', dx = sx * lanes, dy = intermediate ? '+pick('16 : 8',y))
    s=change(s,'@workgroup_size(16,${dy})','@workgroup_size(${sx},${dy})')
    s=change(s,'lane.y*16u+lane.x','lane.y*${sx}u+lane.x')
    s=change(s,'i+=${16*dy}u','i+=${sx*dy}u')
    trial.set(xl,s)
    flags.delete(flag)
  }
}
