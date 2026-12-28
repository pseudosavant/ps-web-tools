// Simulate discovery working between a new participant and just one of the
// two people in the room. Never read the contents of the discovery messages.
import assert from 'node:assert/strict'

const blockMs = Number(process.env.PAIR_BLOCK_MS ?? 11500)
const limit = Number(process.env.PAIR_DEADLINE_MS ?? 30000)
assert.ok(blockMs >= 0 && blockMs < 45000 && limit > 0 && limit < 120000)

let host, late, start, blocked
export function block(a, b) {
  if (a === b || !(a === host && b === late || a === late && b === host)) return false
  if (performance.now() - start >= blockMs) return false
  blocked++
  return true
}
export async function run({ makePage, joined, load, home }) {
  host = await makePage()
  const first = await makePage()
  await load(host, home)
  joined.add(host)
  await host.click('#open-create')
  await host.click('#first-copy')
  const link = await host.evaluate(() => window.copied)
  async function join(page, name) {
    await load(page, link)
    await page.fill('#display-name', name)
    joined.add(page)
    blocked = 0
    start = performance.now()
    await page.click('#join-button')
    await page.waitForSelector('.tile:not(.tile-self)', { timeout: 45000 })
  }
  await host.click('#mic-button')
  await join(first, 'First guest')
  await first.click('#mic-button')
  await host.click('#more-button')
  await host.click('#record-open')
  await host.click('#record-start')
  const live = '#record-bar[data-phase=live]'
  await first.waitForSelector(live)
  late = await makePage()
  await late.setViewportSize({ width: 390, height: 844 })
  await join(late, 'Late guest')
  const elapsed = () => Math.round(performance.now() - start)
  const firstMs = elapsed()
  const links = () => Promise.all([host, first, late].map(p => p.evaluate(() => ({
    linked: window.pcs.filter(c => c.connectionState === 'connected').length,
    pending: window.pcs.filter(c => ['new','connecting'].includes(c.connectionState)).length,
    people: document.querySelectorAll('.tile').length,
    notified: !document.querySelector('#record-bar').hidden
  }))))
  if (blockMs > 0 && firstMs < blockMs) {
    assert.ok(blocked)
    const partial = await links()
    assert.equal(partial[2].notified, false)
    console.log(JSON.stringify({ firstMs, partial }))
  }
  const both = async fn => Promise.all([host, first, late].map(fn))
  try {
    await late.waitForSelector(live, { timeout: limit })
    const noticeMs = elapsed()
    await late.click('#mic-button')
    await both(p => p.waitForFunction(() => window.pcs.filter(pc => pc.connectionState === 'connected').length === 4 &&
      document.querySelectorAll('.media-audio').length === 2))
    console.log(JSON.stringify({ firstMs, blocked, blockMs, noticeMs, afterRestoreMs: noticeMs - blockMs, ready: await links() }))
  } catch (error) {
    console.log(JSON.stringify({ firstMs, blocked, blockMs, elapsed: elapsed(), incomplete: await links() }))
    throw error
  }
  await host.waitForTimeout(2000)
  await host.click('#record-bar')
  await host.click('#record-stop')
  await host.waitForSelector('#recordings-dialog')
  assert.equal(await host.locator('#recordings-list select option').count(), 4)
  await host.click('#recordings-dialog .button[data-close=recordings-dialog]')
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await both(p => p.waitForSelector('#post-call'))
  host = late = null
}
