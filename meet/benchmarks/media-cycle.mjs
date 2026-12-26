// Compare events across two browser processes on one machine. Use only the
// fake devices from join.mjs, including for the simulated screen picker.
import assert from 'node:assert/strict'

export async function prepare(host, guest) {
  for (const page of [host, guest]) await page.addInitScript(() => {
    const now = window.tick = () => Math.round(performance.timeOrigin + performance.now())
    window.events = []
    const frames = window.cameraFrames = []
    document.addEventListener('click', event => {
      const id = event.target.closest('button')?.id
      if (!['mic-button', 'camera-button', 'stop-sharing'].includes(id)) return
      window.beforeStop = window.pcs.flatMap(pc => pc.getSenders()).map(s => s.track)
        .filter(track => track?.readyState === 'live')
    }, true)
    const mark = name => window.events.push([name, now()])
    const inputs = window.inputs = { audio: [], video: [], screen: [] }
    const devices = navigator.mediaDevices
    const capture = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async constraints => {
      const stream = await capture(constraints)
      for (const track of stream.getTracks()) {
        inputs[track.kind].push(track)
        mark(track.kind + '-open')
      }
      return stream
    }
    devices.getDisplayMedia = async () => {
      const stream = await capture({ video: true })
      inputs.screen.push(stream.getVideoTracks()[0])
      return stream
    }
    document.addEventListener('click', e => {
      const id = e.target.closest('button')?.id
      if (id) mark(id)
    }, true)
    document.addEventListener('change', e => mark(e.target.id), true)
    document.addEventListener('playing', e => {
      const el = e.target
      if (el.matches('.media-audio')) mark('audio')
      if (!el.matches('.tile:not(.tile-self) video')) return
      const name = el.closest('.tile-screen') ? 'screen' : 'camera'
      mark(name)
      const stream = el.srcObject
      let first = true
      function presented() {
        if (el.srcObject !== stream || !el.isConnected) return
        if (first) mark(name + '-frame')
        first = false
        if (name !== 'camera') return
        frames.push(now())
        el.requestVideoFrameCallback(presented)
      }
      el.requestVideoFrameCallback(presented)
    }, true)
  })
}

async function time(page, key, after = 0) {
  const handle = await page.waitForFunction(([key, after]) =>
    window.events.find(([name, at]) => name === key && at > after)?.[1], [key, after], { timeout: 30000 })
  return handle.jsonValue()
}

async function click(page, id) {
  await page.click('#' + id)
  return page.evaluate(id => window.events.findLast(([name]) => name === id)[1], id)
}

async function stopped(page, kind) {
  const state = await page.evaluate(kind => {
    const clones = window.beforeStop.filter(track => track.kind === (kind === 'audio' ? 'audio' : 'video'))
    return { input: window.inputs[kind].at(-1)?.readyState, ended: clones.filter(t => t.readyState === 'ended').length }
  }, kind)
  assert.deepEqual(state, { input: 'ended', ended: 1 }, kind + ' or its outgoing copy was left open')
}

async function switchCamera(host, guest) {
  await host.click('#settings-button')
  const other = await host.waitForFunction(() => {
    const current = window.inputs.video.at(-1).getSettings().deviceId
    return [...document.querySelector('#camera-input').options].find(o => o.value && o.value !== current)?.value
  })
  const id = await other.jsonValue()
  await guest.evaluate(() => {
    const video = document.querySelector('.tile:not(.tile-self) video')
    window.beforeSwitch = { video, stream: video.srcObject }
  })
  await host.selectOption('#camera-input', id)
  await host.waitForFunction(id => window.inputs.video.at(-1).getSettings().deviceId === id &&
    window.inputs.video.at(-2).readyState === 'ended', id)
  const change = await time(host, 'camera-input')
  const attached = await host.waitForFunction(() => {
    const track = window.inputs.video.at(-1)
    const live = window.pcs.flatMap(pc => pc.getSenders()).some(s =>
      s.track?.kind === 'video' && s.track.enabled && s.track.readyState === 'live')
    return track.readyState === 'live' && live && window.tick()
  })
  const at = await attached.jsonValue()
  await host.keyboard.press('Escape')
  // A source switch must keep the receiving element and stream intact.
  const frame = await guest.evaluate(() => {
    const { video, stream } = window.beforeSwitch
    if (!video.isConnected || video.srcObject !== stream) return false
    return new Promise(resolve => {
      const timeout = setTimeout(() => resolve(false), 12000)
      video.requestVideoFrameCallback(() => {
        clearTimeout(timeout)
        resolve(video.srcObject === stream && window.tick())
      })
    })
  })
  assert.ok(frame, 'Camera switch interrupted playback')
  return { switchAttached: at - change, nextFrame: frame - change }
}

async function checkAudio(page) {
  await page.waitForFunction(async () => {
    const current = document.querySelector('.media-audio')?.srcObject?.getAudioTracks()[0]
    if (!current) return false
    for (const pc of window.pcs) {
      if (pc.connectionState !== 'connected') continue
      const stats = await pc.getStats()
      if ([...stats.values()].some(s => s.type === 'inbound-rtp' && s.kind === 'audio' &&
          s.trackIdentifier === current.id && s.totalAudioEnergy > 0)) return true
    }
    return false
  })
}

// Alternate one-sided and simultaneous mute cycles. Check actual playback
// on both sides and report how many native media sections remain in use.
async function exerciseMicrophones(host, guest, cycles) {
  const clients = [host, guest]
  const hearing = page => page.waitForFunction(() => {
    const audio = document.querySelector('.media-audio')
    return audio?.srcObject && audio.currentTime > 0 && !audio.paused && !audio.muted
  }, undefined, { timeout: 30000 })
  const counts = page => page.evaluate(() => {
    const peers = window.pcs.filter(pc => pc.connectionState === 'connected')
    const slots = peers.flatMap(pc => pc.getTransceivers())
    return {
      slots: slots.length,
      idle: slots.filter(t => t.currentDirection === 'inactive').length,
      senders: slots.filter(t => t.sender.track?.readyState === 'live').length,
      microphones: window.inputs.audio.filter(t => t.readyState === 'live').length,
      sections: peers.reduce((n, pc) => n + (pc.localDescription?.sdp.match(/^m=/gm)?.length ?? 0), 0)
    }
  })
  await click(guest, 'mic-button')
  await Promise.all(clients.map(hearing))
  const began = performance.now()
  for (let i = 0; i < cycles; i++) {
    const both = i % 3 === 1
    const sender = i % 3 === 0 ? host : guest
    const senders = both ? clients : [sender]
    const receivers = both ? [guest, host] : [sender === host ? guest : host]
    await Promise.all(senders.map(page => click(page, 'mic-button')))
    await Promise.all(receivers.map(page => page.waitForSelector('.media-audio', { state: 'detached' })))
    for (const page of senders) await stopped(page, 'audio')
    const start = await Promise.all(senders.map(page => click(page, 'mic-button')))
    await Promise.all(clients.map(hearing))
    const restarted = await Promise.all(receivers.map((page, index) => time(page, 'audio', start[index])))
    if (i % 5 === 3) await guest.waitForTimeout(1150)
    const info = await Promise.all(clients.map(counts))
    assert.deepEqual(info.map(c => c.microphones), [1, 1])
    assert.deepEqual(info.map(c => c.senders), [2, 1])
    console.log(JSON.stringify({ turn: i, ms: Math.max(...restarted.map((at, j) => at - start[j])), info }))
  }
  await Promise.all(clients.map(checkAudio))
  const at = await guest.evaluate(() => window.tick())
  await guest.waitForFunction(at => window.cameraFrames.at(-1) > at, at, { timeout: 30000 })
  await guest.waitForTimeout(1500)
  console.log(JSON.stringify({ settled: await Promise.all(clients.map(counts)) }))
  return { cycles, elapsed: Math.round(performance.now() - began) }
}

export async function measureMedia(host, guest) {
  try {
    await guest.click('#dock-people')
    const join = await time(guest, 'join-button')
    const firstAudio = await time(guest, 'audio') - join
    const firstFrame = await time(guest, 'camera-frame') - join
    const opened = await time(guest, 'camera') - join
    const cycles = Number(process.env.MIC_CYCLES || 0)
    assert.ok(Number.isSafeInteger(cycles) && cycles >= 0)
    if (cycles) return exerciseMicrophones(host, guest, cycles)
    const watch = Number(process.env.MEDIA_WATCH_MS || 0)
    assert.ok(Number.isSafeInteger(watch) && watch >= 0)
    if (watch) await host.waitForTimeout(watch)
    const mute = await click(host, 'mic-button')
    await stopped(host, 'audio')
    await guest.waitForSelector('.media-audio', { state: 'detached' })
    const muted = await guest.evaluate(() => window.tick()) - mute
    const unmute = await click(host, 'mic-button')
    const micRestart = await time(guest, 'audio', unmute) - unmute
    // Include the frame before mute and the one after the observation window.
    // Count gaps on the remote element, independent of the sender's statistics.
    let micFrameGap
    if (watch) {
      await host.waitForTimeout(watch)
      const end = await guest.evaluate(() => window.tick())
      await guest.waitForFunction(end => window.cameraFrames.at(-1) > end, end)
      micFrameGap = await guest.evaluate(([start, end]) => {
        let max = 0
        for (const [i, at] of window.cameraFrames.entries()) {
          if (i && at >= start) max = Math.max(max, at - window.cameraFrames[i - 1])
          if (at > end) break
        }
        return max
      }, [mute, end])
    }
    const off = await click(host, 'camera-button')
    await stopped(host, 'video')
    await guest.waitForFunction(() => !document.querySelector('.tile:not(.tile-self) video')?.srcObject)
    const cameraOff = await guest.evaluate(() => window.tick()) - off
    const pause = Number(process.env.CAMERA_PAUSE_MS || 0)
    const videoCounters = page => page.evaluate(async () => {
      const all = await Promise.all(window.pcs.filter(pc => pc.connectionState === 'connected').map(pc => pc.getStats()))
      return all.flatMap(rows => [...rows.values()].filter(r => r.kind === 'video' && r.type === 'outbound-rtp')
        .map(r => ({ id: r.id, frames: r.framesEncoded ?? 0, height: r.frameHeight, hardware: r.powerEfficientEncoder })))
    })
    let paused
    if (pause) {
      await host.waitForTimeout(350)
      const before = await videoCounters(host)
      await host.waitForTimeout(pause)
      paused = await videoCounters(host)
      assert.equal(await guest.locator('.tile:not(.tile-self) video').evaluateAll(els => els.some(v => v.srcObject)), false)
      for (const r of paused) assert.equal(r.frames, before.find(old => old.id === r.id)?.frames,
        'Video frames were encoded with the camera off')
    }
    const on = await click(host, 'camera-button')
    const cameraRestart = await time(guest, 'camera-frame', on) - on
    let fresh
    if (pause) {
      await guest.waitForFunction(on => window.cameraFrames.filter(t => t > on).length >= 6, on)
      fresh = await guest.evaluate(on => window.cameraFrames.filter(t => t > on)[5] - on, on)
      // A callback may include the buffered frame when the same receiver
      // is reattached. Require six new encoded frames independently.
      await host.waitForTimeout(800)
      const live = await videoCounters(host)
      assert.ok(live.some(r => r.frames >= 6 + (paused.find(old => old.id === r.id)?.frames ?? 0)),
        JSON.stringify({ paused, live }))
      console.log(JSON.stringify({ pause, fresh, hardware: live.some(r => r.hardware), height: Math.max(...live.map(r => r.height || 0)) }))
    }
    const switched = await switchCamera(host, guest)
    await host.click('#screen-button')
    const share = await click(host, 'start-share')
    const screenFrame = await time(guest, 'screen-frame', share) - share
    const stop = await click(host, 'stop-sharing')
    await stopped(host, 'screen')
    await guest.waitForSelector('.tile-screen', { state: 'detached' })
    const screenStop = await guest.evaluate(() => window.tick()) - stop
    await checkAudio(guest)
    const senders = await host.evaluate(() => window.pcs.flatMap(pc => pc.getSenders())
      .filter(s => s.track?.readyState === 'live' && s.track.enabled).map(s => s.track.kind).sort())
    assert.deepEqual(senders, ['audio', 'video'])
    if (await guest.locator('[data-startup-delays]').count()) {
      await guest.click('#dock-people')
      const report = await guest.waitForFunction(() => {
        const timing = document.querySelector('#startup-timing dl').dataset.timing
        const values = Object.fromEntries(JSON.parse(timing)[1])
        return values.screenPlaying && values
      })
      const phases = await report.jsonValue()
      assert.ok(phases.cameraAttached <= phases.cameraPlaying)
      assert.equal(phases.mediaPlaying, Math.min(phases.cameraPlaying, phases.audioPlaying))
      assert.ok(Math.abs(phases.audioPlaying - firstAudio) < 100)
      assert.ok(Math.abs(phases.cameraPlaying - opened) < 100)
      assert.ok(phases.screenPlaying > phases.cameraPlaying)
      await guest.click('#dock-people')
    }
    return { firstAudio, firstFrame, muted, micRestart, ...(watch ? { micFrameGap } : {}),
      cameraOff, cameraRestart, ...(pause ? { fresh } : {}), ...switched, screenFrame, screenStop }
  } finally {
    if (process.env.MEDIA_TRACE) {
      const events = await Promise.all([host, guest].map(page => page.evaluate(() => window.events)))
      const start = events[1].find(([key]) => key === 'join-button')[1]
      console.log(JSON.stringify({ events: events.map(list => list.map(([name, at]) => [name, at - start])) }))
    }
  }
}
