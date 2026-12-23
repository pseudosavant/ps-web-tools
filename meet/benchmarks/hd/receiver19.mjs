// Run locally with no listening server. Optional paired mode exchanges
// ephemeral descriptions only through two interactive, trusted terminals.
import assert from 'node:assert/strict'
import {open,readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {fileURLToPath} from 'node:url'
import {deflateRawSync,inflateRawSync} from 'node:zlib'

export function settings(env) {
  const source = env.RECEIVER19 || 'raw'
  const height = Number(env.HEIGHT19 || 1080)
  const blurLevel = env.BLUR19 || 'low'
  const reverse = env.REVERSE19==='1'
  const ms = Number(env.WINDOW19_MS || 10000)
  const count = Number(env.WINDOWS19 || 3)
  assert.ok(['raw','xl','xl1024','prototype','small','adaptive'].includes(source))
  assert.ok(height===1080 || (height===720 && source==='adaptive'))
  assert.ok(['very-low','low','very-high'].includes(blurLevel))
  assert.ok(!env.REVERSE19 || ['0','1'].includes(env.REVERSE19))
  assert.ok(Number.isSafeInteger(ms) && ms>=2000 && ms<=30000)
  assert.ok(Number.isSafeInteger(count) && count>0 && ms*count<=60000)
  return {source,height,blurLevel,reverse,ms,count}
}

export function token(description,source) {
  return deflateRawSync(JSON.stringify({description,source})).toString('base64url')
}

export function unpack(text,type,source) {
  try {
    if (text.length>16384 || !/^[a-zA-Z0-9_-]+$/.test(text)) throw Error()
    const data = JSON.parse(inflateRawSync(Buffer.from(text,'base64url'),{maxOutputLength:32768}))
    const {sdp} = data.description
    if (data.description.type!==type || data.source!==source || typeof sdp!=='string' ||
        !sdp.startsWith('v=0\r\n') || sdp.match(/^m=/gm)?.length!==2 ||
        !/^m=video /m.test(sdp) || !/^m=application /m.test(sdp)) throw Error()
    return {type,sdp}
  } catch { throw Error('Wrong pairing text or source') }
}

async function paste(type,source) {
  const rl = createInterface({input:process.stdin,output:process.stderr})
  try {
    const signal = AbortSignal.timeout(120000)
    return unpack((await rl.question('Paste the private '+type+' and press Enter. ',{signal})).trim(),type,source)
  } finally { rl.close() }
}

async function fakeCamera(path) {
  assert.ok(path && path.endsWith('.y4m'), 'Set TEST_CAMERA to the approved 1080p30 recording')
  const file = await open(path,'r')
  try {
    const header = Buffer.alloc(512)
    await file.read(header)
    const fields = header.toString('ascii').split('\n')[0].split(' ')
    assert.ok(['YUV4MPEG2','W1920','H1080','F30:1','Ip'].every(v=>fields.includes(v)))
  } finally { await file.close() }
  return '--use-file-for-fake-video-capture='+resolve(path)
}

async function endpoint(browser,source,overrides) {
  const pinned = ['small','xl','xl1024','prototype'].includes(source)
  const trial = new Map(overrides)
  if (source==='prototype') {
    const {beta17} = await import('./source18.mjs')
    const {xlRenderer18,xlKernel18} = await import('./xl18.mjs')
    const {blur18} = await import('./blur18.mjs')
    const flags = 'xlStem18+xlCat18+xlRGB18+xlFlat18'
    const name = 'longpipe-webgpu.js'
    trial.set(name,blur18(xlRenderer18(beta17(name),flags),'edge18+cover18',name))
    trial.set('longpipe-integer.js',await xlKernel18(flags))
  }
  const home = 'http://127.0.0.1:4173/meet/'
  const context = await browser.newContext({serviceWorkers:'block',viewport:{width:1920,height:1080}})
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (url===home) return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'})
    const key = url.slice(home.length)
    if (!url.startsWith(home) || !/^(?:benchmarks\/hd\/receiver19\.js|[\w-]+\.js|vendor\/background-effects\/longpipe\/[\w.-]+\.(?:js|bin))$/.test(key)) {
      return route.abort()
    }
    const path = fileURLToPath(new URL('../../'+key,import.meta.url))
    if (pinned && key==='background-models.js') {
      // Anchor the output resolution exactly as in PIN_OUTPUT15.
      const before = trial.get(key) ?? await readFile(path,'utf8')
      const body = before.replace('return hd && !limited ? 1080 : defaultHeight','return hd ? 1080 : defaultHeight')
      assert.notEqual(body,before)
      return route.fulfill({contentType:'application/javascript',body})
    }
    if (trial.has(key)) return route.fulfill({contentType:'application/javascript',body:trial.get(key)})
    return route.fulfill({path})
  })
  const page = await context.newPage()
  await page.goto(home)
  return page
}

export async function main(env,role='--local',overrides,variant,measure) {
  assert.ok(!measure || role==='--local')
  assert.ok(!overrides || role==='--local')
  const opts = settings(env)
  assert.ok(['--local','--sender','--receiver'].includes(role))
  if (role!=='--local') {
    assert.ok(process.stdin.isTTY && process.stderr.isTTY,'Private interactive terminal required')
    process.stderr.write('Send the pairing text only to your trusted peer. It contains temporary connection credentials.\n')
  }
  const {chromium} = createRequire(import.meta.url)(env.PLAYWRIGHT_PATH || 'playwright')
  const args = ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']
  if (role!=='--receiver') args.push(await fakeCamera(env.TEST_CAMERA))
  const browser = await chromium.launch({executablePath:env.CHROME_PATH || undefined,args})
  try {
    const tag = JSON.stringify(opts)
    const sender = role!=='--receiver' && await endpoint(browser,opts.source,overrides)
    const receiver = role!=='--sender' && await endpoint(browser,undefined,overrides)
    if (sender) await sender.evaluate(()=>{window.fakeReceiver19=true})
    const offer = sender
      ? await sender.evaluate(async opts=>(await import('./benchmarks/hd/receiver19.js')).send(opts),opts)
      : await paste('offer',tag)
    if (!receiver) process.stderr.write('Private offer\n'+token(offer,tag)+'\n')
    const answer = receiver
      ? await receiver.evaluate(async offer=>(await import('./benchmarks/hd/receiver19.js')).receive(offer),offer)
      : await paste('answer',tag)
    if (!sender) process.stderr.write('Private answer\n'+token(answer,tag)+'\n')
    const end = await measure?.(browser,receiver)
    const [sourceStats,rows] = await Promise.all([
      sender && sender.evaluate(answer=>window.accept19(answer),answer),
      receiver && receiver.evaluate(opts=>window.measure19(opts),{...opts,paired:!sender})
    ])
    console.log(JSON.stringify({browser:browser.version(),role,variant,...opts,
      resources:await end?.(),sender:sourceStats || undefined,rows:rows || undefined}))
    if (sender) assert.ok(sourceStats.valid,'Invalid sender. Check dimensions and visibility.')
    if (receiver) {
      assert.ok(rows.length===4*opts.count && rows.every(r=>r.valid),'Invalid windows. Check dimensions and visibility.')
    }
  } finally { await browser.close() }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const role = process.argv[2]
  try { await main(process.env,role) }
  catch (error) {
    // Do not echo SDP parsing errors to paired-mode logs.
    if (role && role!=='--local') console.error('Check the recording, WebGPU support, private pairing text and LAN.')
    else console.error(error)
    process.exitCode = 1
  }
}
