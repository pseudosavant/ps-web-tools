import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildGeometry, fractureU, pile } from '../geometry.js'

const { vertices, indices, parts } = buildGeometry()
const logs = parts.slice(0, pile.length)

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
