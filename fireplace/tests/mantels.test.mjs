import test from 'node:test'
import assert from 'node:assert/strict'
import { lodge } from '../lodge.js'
import { deco } from '../deco.js'
import { chateau } from '../chateau.js'

function collect(build) {
  const parts = []
  build({
    box(){},round(){},pin(){},pick:choices=>choices[0],
    part(id,x,y,z,w,h,d,color,turn=0) {
      parts.push({id,x,y,z,w,h,d,color,turn})
    }
  })
  return parts
}

// The only parts sharing a bounding box are two halves of one 2 x 2
// square. The diamond on each medallion fits inside the round tile.
function overlap(a,b) {
  if (a.id === 35787 && b.id === 35787 && a.x === b.x && a.y === b.y &&
      Math.abs(Math.abs(a.turn-b.turn)-Math.PI) < 1e-6) return false
  const half = p=>p.id === 3070 && p.turn ? Math.SQRT1_2 : 0
  const wa = half(a) || a.w/2, ha = half(a) || a.h/2
  const wb = half(b) || b.w/2, hb = half(b) || b.h/2
  return Math.abs(a.x-b.x) < wa+wb-.0001 &&
    Math.abs((a.y+a.h/2)-(b.y+b.h/2)) < ha+hb-.0001 &&
    Math.abs((a.z-a.d/2)-(b.z-b.d/2)) < (a.d+b.d)/2-.0001
}

const tiles = new Set([3070,3069,2431,6636,3068,87079,98138,35787])

function attachments(parts) {
  // Work in tenths of a stud to put the side studs, plate courses
  // and center jumpers on the same integer grid.
  const studs = new Map(), sockets = []
  const key = (x,y,z,face)=>[x,y,z].map(v=>Math.round(10*v)).join(',')+face
  const peg = (p,k)=>{
    assert.ok(!studs.has(k),'two studs occupy '+k)
    studs.set(k,p)
  }
  const socket = (p,k)=>sockets.push([p,k])
  for (const p of parts) {
    const {id,x,y,z,w,h,d,turn} = p
    if (d === .4) {
      // A triangle grips the corner at its right angle.
      if (id === 35787) {
        const i = Math.round(turn/(Math.PI/2))
        socket(p,key(x+(i === 0 || i === 3 ? -.5 : .5),y+(i<2 ? .5 : 1.5),z-d,'front'))
        continue
      }
      for (let i=0;i<w;i++) for (let j=0;j<h;j++) {
        const u = x-w/2+i+.5, v = y+j+.5
        socket(p,key(u,v,z-d,'front'))
        if (!tiles.has(id) && id !== 18674) peg(p,key(u,v,z,'front'))
      }
      if (id === 18674) peg(p,key(x,y+1,z,'front'))
      continue
    }
    for (let i=0;i<w;i++) for (let j=0;j<d;j++) {
      const u = x-w/2+i+.5, v = z-j-.5
      if (id !== 2339 || Math.abs(u) === 9.5) socket(p,key(u,y,v,'up'))
      if (!tiles.has(id)) peg(p,key(u,y+h,v,'up'))
      if (id === 22885) {
        peg(p,key(u,y+.5,z,'front'))
        peg(p,key(u,y+1.5,z,'front'))
      }
    }
  }
  const graph = new Map(parts.map(p=>[p,new Set()]))
  for (const [p,k] of sockets) {
    const q = studs.get(k)
    if (p.d === .4) assert.ok(q,'unmounted tile '+p.id+' at '+k)
    if (!q) continue
    graph.get(p).add(q)
    graph.get(q).add(p)
  }
  const connected = new Set([parts.find(p=>p.y === 0)])
  for (const p of connected) for (const q of graph.get(p)) connected.add(q)
  assert.equal(connected.size,parts.length)
}

for (const build of [lodge,deco,chateau]) {
  test(build.name+' uses connected courses and nonintersecting mantel parts', () => {
    const parts = collect(build)
    assert.ok(parts.length>100)
    const arches = parts.filter(p=>p.id === 2339)
    assert.equal(arches.length,build === deco ? 0 : 6)
    for (const [i,p] of parts.entries()) {
      assert.ok(p.id && p.color)
      assert.ok(Number.isInteger(p.w))
      if (p.d !== .4) {
        assert.ok(Number.isInteger(p.d))
        assert.ok(Math.abs(Math.round(p.y/.4)-p.y/.4)<1e-6)
        assert.ok(Number.isInteger(p.x-p.w/2))
        assert.ok(Number.isInteger(p.z-.5))
      } else assert.ok(Number.isInteger(p.h))
      for (let j=0;j<i;j++) {
        const q = parts[j]
        if (overlap(p,q)) assert.fail('overlap '+JSON.stringify([p,q]))
      }
    }
    attachments(parts)
  })
}
