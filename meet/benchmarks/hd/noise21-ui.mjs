// Render the real demo at desktop and phone-sized viewports.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const { chromium }=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const origin='http://127.0.0.1:4173/meet/benchmarks/hd/'
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try {
  const page=await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce'})
  const blocked=[],errors=[]
  page.on('pageerror',err=>errors.push(String(err)))
  page.on('console',event=>{if(event.type()==='error')errors.push(event.text())})
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===origin+'noise21-reference.js')return route.fulfill({path:'benchmarks/hd/noise21-reference.js'})
    if(url.startsWith(origin)){
      const key=url.slice(origin.length)
      if(/^noise21(?:\.html|-(?:demo|filter)\.js)$/.test(key)){
        return route.fulfill({path:'benchmarks/hd/'+key})
      }
    }
    blocked.push(url)
    return route.abort()
  })
  await page.goto(origin+'noise21.html')
  const status=page.locator('#status')
  assert.match(await status.textContent(),/This frame/)
  for(const width of [1280,360,320]){
    await page.setViewportSize({width,height:800})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.LAB)await page.screenshot({path:resolve(process.env.LAB,'noise-'+width+'.png'),fullPage:true})
  }
  for(const profile of ['axisGuard','derivative','axisStrong']) {
    await page.selectOption('#filter',profile)
    for(const light of ['sensor','night','clean']) {
      await page.selectOption('#light',light)
      const text=await status.textContent()
      console.log(profile,light,text)
      if(light==='clean')assert.match(text,/0.00 before, 0.00 after/)
      else {
        const [,before,after]=text.match(/([\d.]+) before, ([\d.]+) after\./)
        assert.ok(+before>+after && +after>0)
      }
      await page.check('#residual')
      assert.equal(await status.textContent(),text)
      await page.uncheck('#residual')
    }
  }
  await page.selectOption('#light','night')
  await page.click('#play')
  await page.waitForTimeout(700)
  assert.equal(await page.locator('#play').textContent(),'Pause')
  await page.click('#play')
  assert.equal(await page.locator('#play').textContent(),'Play')
  assert.deepEqual(errors,[])
  assert.deepEqual(blocked,[])
} finally {await browser.close()}
