import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Fire } from '../simulation.js'

const reference = { intensity: 100, airflow: 5 }
const realistic = { ...reference, mode: 'realistic' }
const wind = { mode: 'wind', duration: 5 }

function fireplace(emit) {
  let seed = 87259
  return new Fire(emit, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  })
}

test('the partly burned starter can split on screen or begin as two pieces', () => {
  const events = []
  const f = new Fire((name,level,pan,i)=>{ if (name === 'collapse') events.push(i) },()=>.5)
  assert.ok(f.logs[3].fuel > f.logs[3].fracture)
  for (let i=0; i<80; i++) f.update(.05,{...reference,speed:'10'})
  assert.deepEqual(events,[3])
  const older = new Fire(undefined,()=>.75)
  assert.ok(older.logs[3].fuel < older.logs[3].fracture)
  assert.ok(older.logs[3].settle > .4)
})

function checkBounds(fire) {
  assert.ok(fire.fire >= 0 && fire.fire <= 1.5)
  for (const key of ['air', 'coals', 'boost']) assert.ok(fire[key] >= 0 && fire[key] <= 1, key)
  assert.equal(fire.logs.length, 7)
  for (const log of fire.logs) {
    for (const key of ['fuel', 'char', 'heat', 'drop', 'settle', 'visibility', 'seed']) {
      assert.ok(log[key] >= 0 && log[key] <= 1, key)
    }
  }
}

test('the gentler opening fire burns more slowly and keeps explicit settings calibrated', () => {
  const gentle = fireplace()
  const full = fireplace().update(0,reference)
  const left = gentle.logs[0].left
  const initial = gentle.fire
  assert.equal(full.rate,1)
  assert.ok(gentle.rate>0 && gentle.rate<full.rate)
  assert.ok(initial<full.fire)
  gentle.update(10)
  full.update(10,reference)
  assert.equal(full.logs[0].left,left-10)
  assert.ok(Math.abs(gentle.logs[0].left-(left-10*.825/1.245))<1e-7)
  assert.ok(gentle.fire<full.fire)
  const accelerated = fireplace().update(1,{speed:'10'})
  assert.ok(Math.abs(accelerated.logs[0].left-gentle.logs[0].left)<1e-7)
  full.restart()
  assert.ok(full.fire>initial)
  gentle.restart()
  assert.equal(gentle.fire,initial)
})

test('starts lit and leaves two free slots, then lands each extra log just once', () => {
  const events = []
  const f = fireplace((...args) => events.push(args))
  checkBounds(f)
  assert.equal(f.remaining, Infinity)
  assert.ok(f.fire > 0.4 && f.fire < 0.5 && f.coals > 0.6)
  assert.deepEqual(f.logs.map(log => log.visibility), [1, 1, 1, 1, 1, 0, 0])
  assert.ok(f.logs.every(log => !log.flight))
  assert.ok(f.addLog())
  assert.ok(f.logs[5].flight > 0)
  assert.equal(f.logs[5].drop, 1)
  assert.equal(f.logs[5].char, 0)
  assert.equal(f.logs[5].heat, 0)
  assert.ok(f.addLog())
  assert.equal(f.addLog(), false)
  assert.equal(f.update(0.3), f)
  assert.ok(f.logs[5].drop > 0 && f.logs[5].drop < 1)
  f.update(0.5)
  assert.equal(f.logs[5].drop, 0)
  assert.equal(f.logs[6].visibility, 0)
  f.update(1)
  assert.equal(f.logs[6].drop, 0)
  f.update(60)
  assert.ok(f.logs[5].char > 0 && f.logs[5].heat > 0.5)
  assert.deepEqual(events.filter(e => e[0] === 'log').map(e => e[3]), [5, 6])
})

test('endless keeps refills staggered and the fire lit over 12 simulated hours at full intensity', () => {
  const f = fireplace()
  const slots = [...f.logs]
  const seeds = slots.map(log => log.seed)
  const replacements = slots.map(() => 0)
  for (let i = 0; i < 12 * 3600; i++) {
    f.update(1,reference)
    assert.equal(f.remaining, Infinity)
    assert.ok(f.fire > 0.5 && f.coals > 0.5)
    if (i % 10 === 0) checkBounds(f)
    f.logs.forEach((log, index) => {
      assert.equal(log, slots[index])
      if (seeds[index] === log.seed) return
      replacements[index]++
      seeds[index] = log.seed
      assert.ok(log.drop > 0)
      assert.equal(log.visibility, 1)
    })
  }
  assert.ok(replacements.slice(0, 5).every(count => count >= 10))
  assert.deepEqual(replacements.slice(5), [0, 0])
})

test('automatic refills go above surviving logs, including wood added by hand', () => {
  const f = fireplace()
  f.addLog()
  // Every original slot is reused. Its new wood must never become a
  // support underneath an older log as it lands.
  for (let i = 0; i < 5; i++) {
    const next = f.logs.slice(0, 5).reduce((a, b) => a.left < b.left ? a : b)
    f.update(next.left / f.rate + 0.01)
    assert.ok(next.automatic)
    for (const other of f.logs) {
      if (other !== next && other.visibility) assert.ok(next.order > other.order)
    }
  }
})

test('realistic consumes fuel, settles, cools, goes out and can be rekindled', () => {
  const f = fireplace().update(0, realistic)
  assert.ok(f.remaining > 45 * 60 && f.remaining < 60 * 60)
  const { fuel, char, settle } = f.logs[2]
  f.update(f.remaining - 240, realistic)
  assert.ok(f.logs[2].fuel < fuel && f.logs[2].char > char && f.logs[2].settle > settle)
  assert.ok(f.logs.every(log => log.fuel === 0))
  assert.ok(f.fire < 0.001 && f.coals > 0.2)
  f.stoke()
  f.update(1, realistic)
  assert.ok(f.fire > 0.01)
  f.update(240, realistic)
  assert.equal(f.coals, 0)
  assert.equal(f.fire, 0)
  assert.equal(f.remaining, 0)
  assert.ok(f.logs.every(log => !log.heat && !log.visibility))
  f.stoke()
  assert.equal(f.boost, 0)
  assert.ok(f.addLog())
  f.update(40, realistic)
  assert.ok(f.fire > 0.2 && f.remaining > 2500)
})

test('10× advances fuel, char and embers while keeping motion on the real clock', () => {
  const fast = { ...realistic, speed: '10' }
  const normal = fireplace().update(600, realistic)
  const f = fireplace().update(60, fast)
  const wood = log => [log.left, log.fuel, log.char, log.visibility]
  assert.deepEqual(f.logs.map(wood), normal.logs.map(wood))
  assert.ok(Math.abs(f.remaining * 10 - normal.remaining) < 1e-6)
  f.update(0, realistic)
  assert.equal(f.remaining, normal.remaining)
  assert.deepEqual(f.logs.map(wood), normal.logs.map(wood))

  for (const fire of [normal, f]) {
    // Match the toss even though the two runs made different random draws.
    fire.random = () => .5
    fire.addLog()
    fire.stoke()
  }
  for (const dt of [0.3, 0.3]) {
    f.update(dt, fast)
    normal.update(dt, realistic)
    assert.equal(f.logs[5].drop, normal.logs[5].drop)
    assert.equal(f.logs[5].age, normal.logs[5].age)
    assert.equal(f.boost, normal.boost)
  }
  assert.equal(f.logs[5].fuel, 1)
  assert.equal(normal.logs[5].fuel, 1)
  f.update(.5, fast)
  normal.update(.5, realistic)
  assert.ok(f.logs[5].fuel < normal.logs[5].fuel)
  f.update(f.remaining + 1, fast)
  assert.equal(f.remaining, 0)
  assert.equal(f.fire + f.coals, 0)
})

test('queued wood stays fresh until impact and only the landed interval burns', () => {
  for (const mode of ['endless','realistic','wind']) for (const speed of ['1','10']) {
    const settings = { mode, speed, duration:5 }
    const f = new Fire(undefined,()=>.5).update(0,settings)
    f.addLog()
    f.addLog()
    const [a,b] = f.logs.slice(-2)
    const initial = b.left
    const remaining = f.remaining
    const end = b.wait + b.flight
    f.update(.6,settings)
    assert.ok(a.drop && b.wait)
    for (const log of [a,b]) {
      assert.equal(log.left,initial)
      assert.equal(log.fuel,1)
      assert.equal(log.char,0)
      assert.equal(log.settle,0)
    }
    f.update(end-.63,settings)
    assert.ok(a.char>0 && a.fuel<1 && !a.drop)
    assert.ok(b.drop && !b.wait)
    assert.equal(b.left,initial)
    assert.equal(b.char,0)
    f.update(.13,settings)
    assert.ok(b.char>0 && b.fuel<1 && !b.drop)
    if (mode !== 'wind') assert.ok(Math.abs(b.left-(initial-.1*f.rate))<1e-7)
    if (mode !== 'endless') assert.ok(Math.abs(f.remaining-(remaining-end-.1))<1e-7)
  }
})

test('a last-second toss cannot extend wind down or split in midair', () => {
  const events = []
  const f = fireplace(name=>events.push(name)).update(299.8,wind)
  assert.ok(f.addLog())
  events.length=0
  f.update(.2,wind)
  assert.equal(f.remaining,0)
  assert.ok(f.logs.every(log=>!log.left && !log.visibility))
  assert.ok(!events.includes('collapse'))
})

test('a 10× fire ignites fresh wood promptly after it lands, even in a short wind down', () => {
  const f = fireplace()
  const fast = {...wind,speed:'10'}
  f.update(0,fast)
  f.addLog()
  const log = f.logs[5]
  f.update(.4,fast)
  assert.ok(log.drop > 0)
  assert.equal(log.burnAge,0)
  assert.equal(log.heat,0)
  f.update(log.flight - .4 + 2,fast)
  assert.ok(Math.abs(log.burnAge-20)<1e-8)
  assert.ok(log.heat>.4)
  f.update(1,wind)
  assert.ok(Math.abs(log.burnAge-21)<1e-8)
  assert.ok(log.heat>.4)
})

test('automatic and manual tosses use the same timing and ignite only after landing', () => {
  for (const speed of ['1', '10']) {
    const impacts = []
    const f = new Fire((type, strength, pan, slot) => {
      if (type === 'log') impacts.push([slot, strength])
    }, () => 0.5)
    const first = f.logs[1]
    f.update(first.left / (f.rate*Number(speed)), { speed })
    assert.ok(first.automatic)
    assert.equal(first.drop, 1)
    assert.equal(first.visibility, 1)
    assert.equal(f.remaining, Infinity)
    assert.ok(f.fire > 0 && f.coals > 0)
    const other = new Fire(undefined, () => 0.5)
    assert.ok(other.addLog())
    const manual = other.logs[5]
    assert.equal(first.flight, manual.flight)
    assert.ok(first.flight >= .72 && first.flight <= .8)
    const advance = dt => {
      f.update(dt, { speed })
      other.update(dt, { speed })
    }
    advance(0.25)
    assert.ok(first.drop > 0 && first.drop < 1)
    assert.equal(first.drop, manual.drop)
    assert.equal(first.visibility, 1)
    assert.equal(first.heat, 0)
    assert.equal(first.burnAge, 0)
    assert.equal(impacts.length, 0)
    advance(first.flight - .25)
    assert.equal(first.drop, 0)
    assert.equal(first.heat, 0)
    assert.equal(first.visibility, 1)
    advance(2)
    assert.ok(first.heat > 0)
    assert.equal(first.burnAge, manual.burnAge)
    assert.deepEqual(impacts, [[1, 0.85]])
  }
})

test('a manual toss waits for an automatic toss to land at both burn speeds', () => {
  for (const speed of ['1','10']) {
    const hits = []
    const f = new Fire((type,strength,pan,id) => {
      if (type === 'log') hits.push(id)
    }, () => .5)
    const auto = f.logs[1]
    f.update(auto.left/(f.rate*Number(speed)), {speed})
    f.addLog()
    const manual = f.logs[5]
    assert.ok(auto.automatic && !manual.automatic)
    assert.ok(manual.wait > auto.flight)
    f.update(.6,{speed})
    assert.ok(auto.drop > 0 && auto.drop < 1)
    assert.equal(manual.drop,1)
    assert.equal(manual.visibility,0)
    assert.equal(manual.burnAge,0)
    assert.equal(manual.heat,0)
    assert.deepEqual(hits,[])
    f.update(.3,{speed})
    assert.deepEqual(hits,[1])
    assert.equal(auto.drop,0)
    assert.equal(manual.visibility,0)
    f.update(.4,{speed})
    assert.equal(manual.visibility,1)
    assert.ok(manual.drop > 0 && manual.drop < 1)
    f.update(.5,{speed})
    assert.deepEqual(hits,[1,5])
    assert.ok(Math.abs(manual.burnAge - (1.8-auto.flight-.18-manual.flight)*Number(speed)) < 1e-7)
    assert.ok(f.addLog())
    assert.equal(f.logs[6].wait,0)
  }
})

test('switching a cold grate to endless tosses one replacement at a time', () => {
  const impacts = []
  const f = fireplace((type, strength, pan, slot) => {
    if (type === 'log') impacts.push(slot)
  })
  f.update(300, wind)
  for (let i = 0; i < 60; i++) {
    f.update(0.1)
    assert.ok(f.logs.filter(log => log.drop > 0).length <= 1)
  }
  assert.deepEqual(impacts, [0, 1, 2, 3, 4])
  assert.deepEqual(f.logs.map(log => log.visibility), [1, 1, 1, 1, 1, 0, 0])
})

test('wind-down speed changes preserve progress and report real seconds left', () => {
  const fast = { ...wind, speed: '10' }
  const f = fireplace().update(60, wind)
  const fuel = f.logs.map(log => log.left)
  f.update(0, fast)
  assert.equal(f.remaining, 24)
  assert.deepEqual(f.logs.map(log => log.left), fuel)
  f.update(4, fast)
  f.update(0, wind)
  assert.equal(f.remaining, 200)
  f.addLog()
  f.update(20, fast)
  assert.equal(f.remaining, 0)
  assert.equal(f.fire + f.coals, 0)
  f.addLog()
  assert.equal(f.remaining, 30)
  f.update(15, fast)
  f.restart()
  assert.equal(f.remaining, 30)
})

test('wind-down keeps its deadline through new fuel, draft and stoking', () => {
  for (const fps of [24, 60, 144]) {
    const f = fireplace()
    const settings = { ...wind, intensity: 100, airflow: 100 }
    for (let i = 0; i < 300 * fps; i++) {
      if (i === 36 * fps) f.addLog()
      if (i === 45 * fps) f.stoke()
      if (i === 85 * fps) settings.intensity = settings.airflow = 0
      if (i === 270 * fps) {
        assert.ok(f.fire < 0.001 && f.coals > 0.05)
        assert.ok(Math.abs(f.remaining - 30) < 1e-6)
      }
      f.update(1 / fps, settings)
    }
    checkBounds(f)
    assert.equal(f.remaining, 0)
    assert.equal(f.fire + f.coals, 0)
    f.update(60, settings)
    assert.equal(f.remaining, 0)
    assert.ok(f.addLog())
    assert.equal(f.remaining, 300)
    f.update(40, settings)
    assert.ok(f.fire > 0)
  }
})

test('mode changes preserve the fire and explicit duration changes restart the timer', () => {
  const f = fireplace().update(60)
  const fuel = f.logs[2].fuel
  f.update(0, wind)
  assert.equal(f.remaining, 300)
  assert.equal(f.logs[2].fuel, fuel)
  f.update(10, wind)
  assert.equal(f.remaining, 290)
  f.update(10, { ...wind, duration: 2 })
  assert.equal(f.remaining, 110)
  f.update(1, realistic)
  assert.ok(f.remaining > 1800)
  f.update(1)
  assert.equal(f.remaining, Infinity)
  f.update(300, wind)
  assert.equal(f.remaining, 0)
  f.update(50,reference)
  assert.ok(f.fire > 0.7)
})

test('adjusting the draft while paused updates the estimate without consuming fuel', () => {
  const f = new Fire()
  f.update(0,{ mode: 'realistic' })
  const earlier = f.remaining
  const left = f.logs.map(log => log.left)
  f.update(0,{ mode: 'realistic', intensity: 0, airflow: 0 })
  assert.ok(f.remaining > earlier)
  assert.equal(f.remaining,Math.max(...left) / f.rate)
  assert.deepEqual(left,f.logs.map(log => log.left))
})

test('closing the damper below the default draft reduces both height and fuel use', () => {
  const fire = airflow => fireplace().update(12,{ intensity:100, airflow })
  const normal = fire(5)
  assert.equal(normal.rate,1)
  for (const airflow of [4,3,2,1,0]) {
    const next = fire(airflow)
    assert.ok(next.fire < fire(airflow+1).fire)
    assert.ok(next.rate < fire(airflow+1).rate)
  }
  const low = fire(0)
  assert.ok(low.fire > 0 && low.fire < normal.fire*.6)
  assert.ok(low.logs[2].fuel > normal.logs[2].fuel)
  assert.ok(Math.abs(fire(100).rate / fire(10).rate - 1.315/.685) < 1e-9)
})

test('airflow, intensity and stoking affect combustion', () => {
  const low = fireplace().update(5, { ...realistic, intensity: 0, airflow: 0 })
  const high = fireplace().update(5, { ...realistic, intensity: 100, airflow: 100 })
  const f = fireplace().update(5, realistic)
  assert.ok(low.fire < f.fire && f.fire < high.fire)
  assert.ok(low.air < f.air && f.air < high.air)
  assert.ok(low.remaining > f.remaining && f.remaining > high.remaining)
  const before = f.fire
  f.stoke()
  assert.equal(f.boost, 1)
  f.update(1, realistic)
  assert.ok(f.fire > before + 0.1)
  f.update(60, realistic)
  assert.equal(f.boost, 0)
  checkBounds(f)
})

test('reports bounded, spatially varied events, without replaying a backlog after a stall', () => {
  const events = []
  const f = fireplace((...args) => events.push(args))
  f.stoke()
  f.addLog()
  for (let frame = 0; frame < 300 * 60; frame++) f.update(1 / 60, wind)
  f.restart()
  assert.equal(f.remaining, 300)
  const types = new Set(events.map(event => event[0]))
  assert.deepEqual(types, new Set(['log', 'stoke', 'collapse', 'pop', 'restart']))
  assert.ok(events.length > 30 && events.length < 400)
  const pans = []
  for (const [type, strength, pan, slot] of events) {
    assert.ok(strength >= 0 && strength <= 1)
    assert.ok(pan >= -1 && pan <= 1)
    assert.ok(Number.isInteger(slot) && slot >= 0 && slot < f.logs.length)
    if (type === 'pop') pans.push(pan)
  }
  assert.ok(Math.min(...pans) < -0.3 && Math.max(...pans) > 0.3)
  events.length = 0
  f.update(1200)
  assert.ok(events.length <= 2)
})
