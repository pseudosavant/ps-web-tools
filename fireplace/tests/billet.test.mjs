import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildGeometry, fractureU, pile, Sections, skinProfiles } from '../geometry.js'

const { vertices, indices, parts } = buildGeometry()
const logs = parts.slice(0, pile.length)

test('gas outlets follow the side mesh through a full turn with no seam', () => {
  const width = 48, rows = 16
  const profile = skinProfiles(vertices,parts,width,rows*pile.length)
  const stride = 2 * width * rows
  assert.equal(profile.length,pile.length*stride)
  for (let n=0; n<logs.length; n++) {
    const start = n*stride
    const strip = profile.subarray(start,start+stride)
    assert.deepEqual(strip.subarray(0,width*2),strip.subarray(-width*2))
    const radius = strip.filter((_,j) => j%2 === 0)
    assert.ok(Math.min(...radius) > 85 && Math.max(...radius) < 255)
    assert.ok(Math.max(...radius)-Math.min(...radius) > 48)
    for (const end of [0,1]) {
      const j = Math.round(logs[n].checks[end]*(rows-1))
      const k = 2 * (j*width + end*(width-1))
      assert.ok(strip[k+1] > 100)
      assert.equal(strip[2*(j*width+width/2)+1],0)
    }
  }
})

test('the same cross section supports a rolled log, then each half after it breaks', () => {
  const profiles = skinProfiles(vertices,parts,48,16*pile.length)
  const stack = new Sections()
  const { axes, supports, beneath } = stack
  const beam = new Float32Array([-.32,0,0,.10,.32,0,0,.21])
  supports.setWood(profiles,axes,0,.23)
  supports.fit(beam,beneath,0,0)
  const fresh = beam[1]
  const rise = supports.rises[0]
  assert.ok(fresh > .262 && fresh < .31)
  assert.ok(Math.abs(fresh-.191-rise) > .002)
  beam[7] += Math.PI
  supports.fit(beam,beneath,0,0)
  assert.ok(Math.abs(beam[1]-.191-.966*rise) < .001)
  const turned = beam[1]
  supports.setWood(profiles,axes,0,1)
  supports.fit(beam,beneath,0,0)
  assert.ok(turned - beam[1] > .01)
  assert.equal(stack.place(0,beam,0,0,.7,true),2)
  assert.equal(axes[pile.length],beneath[1])
  assert.ok(supports.rises[1] > .05)
  assert.notEqual(supports.rises[0],supports.rises[1])
})

test('angled saw planes recover the same grain coordinate on the split faces', () => {
  for (const [id, { offset, intact, planes }] of logs.entries()) {
    const [ly,lz,ry,rz] = planes
    let checked = 0
    for (const index of indices.subarray(offset/2,offset/2+intact)) {
      const k = 6*index
      const [x,y,z,u] = vertices.subarray(k,k+4)
      // The mesh also has chipped rims and a jagged fracture.
      if (u < .064 || u > .936 || Math.abs(u-fractureU[id]) < .001) continue
      const a = ly*y+lz*z
      const b = ry*y+rz*z
      assert.ok(Math.abs((x-a)/(1+b-a) - u) < 1e-6)
      checked++
    }
    assert.ok(checked > 1000)
  }
})

test('the bark and both saw cuts form a closed surface with matching displacement UVs', () => {
  for (const { offset, count } of logs) {
    const points = new Map(), welded = new Map(), edges = new Map()
    // Weld only vertices that share both position and displacement UV.
    // At the back seam the thermal rows at 0 and 1 are identical and
    // the vertex shader fades relief to zero on both sides.
    const ids = Array.from(indices.subarray(offset / 2, offset / 2 + count), index => {
      const k = index * 6
      if (!welded.has(index)) {
        const [x, y, z, u, v] = vertices.subarray(k, k + 5)
        assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1)
        const key = [x, y, z, u, v % 1].join(',')
        if (!points.has(key)) points.set(key, index)
        welded.set(index, points.get(key))
      }
      return welded.get(index)
    })
    for (let i = 0; i < ids.length; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = ids[i + j], b = ids[i + (j + 1) % 3]
        const key = a * 65536 + b
        assert.ok(!edges.has(key), 'duplicate directed edge')
        edges.set(key, b * 65536 + a)
      }
    }
    for (const reverse of edges.values()) assert.ok(edges.has(reverse), 'open seam')
  }
})

test('chipped edges and narrow checks never fold a triangle inside out', () => {
  for (const { offset, count } of logs) {
    for (let i = offset / 2; i < offset / 2 + count; i += 3) {
      const a = indices[i] * 6, b = indices[i + 1] * 6, c = indices[i + 2] * 6
      const v = vertices, cap = v[a + 5]
      assert.equal(v[b + 5], cap)
      assert.equal(v[c + 5], cap)
      const dx = v[b] - v[a], dy = v[b + 1] - v[a + 1], dz = v[b + 2] - v[a + 2]
      const ex = v[c] - v[a], ey = v[c + 1] - v[a + 1], ez = v[c + 2] - v[a + 2]
      const nx = dy * ez - dz * ey, ny = dz * ex - dx * ez, nz = dx * ey - dy * ex
      const outward = cap ? nx * cap : ny * v[a + 1] + nz * v[a + 2]
      assert.ok(outward > 0, 'triangle has zero area or faces inward')
    }
  }
})

test('a split leaves two capped pieces without any triangle spanning the gap', () => {
  for (const [id, { offset, count }] of logs.entries()) {
    const cut = fractureU[id]
    const caps = new Set()
    for (let i = offset / 2; i < offset / 2 + count; i += 3) {
      const side = j => Math.sign(vertices[6*indices[i+j]+3] - cut)
      assert.notEqual(side(0), 0)
      assert.equal(side(1), side(0))
      assert.equal(side(2), side(0))
      const cap = vertices[6*indices[i]+5]
      if (Math.abs(cap) === 2) {
        assert.equal(Math.sign(cap), -side(0))
        caps.add(cap)
      }
    }
    assert.equal(caps.size, 2)
  }
})

test('intact logs skip exactly the buried caps and both checks meet their cut edges', () => {
  for (const {offset, count, intact, checks} of logs) {
    const rim = [new Map(),new Map()]
    assert.ok(intact > 0 && intact < count)
    assert.equal(intact % 3,0)
    for (let i=0; i<count; i++) {
      const k = 6 * indices[offset/2+i]
      const u = vertices[k+3], v = vertices[k+4], cap = vertices[k+5]
      assert.equal(Math.abs(cap) === 2, i >= intact)
      if (u === 0 || u === 1) rim[u].set(v,(rim[u].get(v) || 0) | (cap ? 1 : 2))
    }
    for (const end of [0,1]) {
      assert.equal(rim[end].get(checks[end]),3)
      assert.ok(checks[end+2] > 0 && checks[end+2] < .35)
    }
  }
})

test('iron bar caps face the same way as their adjoining bevels', () => {
  const {offset, count} = parts[pile.length]
  const edges = new Set()
  for (let i=offset/2; i<offset/2+count; i+=3) {
    for (let j=0; j<3; j++) {
      const a = indices[i+j], b = indices[i+(j+1)%3]
      const edge = a*65536+b
      assert.ok(!edges.has(edge))
      if (!edges.delete(b*65536+a)) edges.add(edge)
    }
  }
  assert.equal(edges.size,0)
})
