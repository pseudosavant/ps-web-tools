import { tracker as previousTracker } from './framing20.js'
import { viewerPolicy, schedule, positionAt } from './framing21.js'

const id=name=>document.getElementById(name)
const presets=document.querySelectorAll('[data-scene]')
const timeline=id('time')
const play=id('play')
const offset=id('offset')
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const widths={square:9/16,wide:27/32,full:1}
const fps=30, end=Number(timeline.max)
let scene='move',width,frames,animation

function smooth(t) {
  const x=Math.max(0,Math.min(1,t))
  return x*x*(3-2*x)
}
function pose(t) {
  const step=offset.valueAsNumber/100
  if (scene==='pair') return .5+.146*smooth((t-.1)/.6)
  if (scene==='talk') return .5+.014*Math.sin(t*4)+.007*Math.sin(t*7)
  if (scene==='lean') return .5+step*(smooth((t-.8)/.3)-smooth((t-1.6)/.3))
  return .5+step*smooth((t-.2)/.5)
}
const face=x=>({x,l:x-.1,r:x+.1,score:.96})
function calculate() {
  // The replay can be scrubbed backwards, but each tracker only sees
  // observations from the current or earlier frames.
  const advance=schedule({...viewerPolicy,width})
  const older=previousTracker({width})
  const left=id('compare').value
  let plan,due=0,prior
  frames=[]
  for (let i=0;i<=end;i++) {
    const t=i/fps, x=pose(t), group=scene==='pair' && t>=.6
    const faces=group?[face(x),face(.354)]:[face(x)]
    if (i>=due) {
      plan=advance(t,faces,()=>faces)
      due=i+Math.round(plan.next*fps)
    }
    const current=.5+(positionAt(plan,t)-.5)*(1-width)
    let base=.5
    if (left==='prior') base=older(t,i%6?undefined:faces).center
    if (left==='instant' && !group) base=Math.max(width/2,Math.min(1-width/2,x))
    const a=(prior?.a??0)+Math.abs((prior?.base??.5)-base)
    const b=(prior?.b??0)+Math.abs((prior?.current??.5)-current)
    const moving=plan.motion && plan.motion.elapsed+t-plan.at<plan.motion.duration
    const waiting=plan.next===.4 && !plan.motion
    prior={t,x,group,base,current,a,b,moving,waiting}
    frames.push(prior)
  }
}

function describe(frame) {
  if (width===1) return 'Full frame shows the entire image. Neither view needs to move.'
  if (frame.group) return 'Two people are visible. The crop holds so it won’t switch between them.'
  if (frame.moving) return 'Moving gently toward one fixed point, then easing to a stop.'
  if (frame.waiting) return 'Waiting for 1.2 seconds of movement to the same side.'
  if (frame.b>0) return 'Settled. Small shifts can happen without moving the view again.'
  if (scene==='talk') return 'Small movements stay inside the center area. The crop holds.'
  if (scene==='lean' && frame.t>1.9) return 'The lean was brief. The crop stayed still.'
  return 'The crop holds until the person stays off center.'
}
function render() {
  const {t,x,group,base,current,a,b}=frames[timeline.valueAsNumber]
  const clock=t.toFixed(1)+' s'
  const windowFor=center=>(640*(center-width/2))+' 0 '+(640*width)+' 360'
  id('base').setAttribute('viewBox',windowFor(base))
  id('follow').setAttribute('viewBox',windowFor(current))
  id('person').setAttribute('transform','translate('+(640*x)+' 0)')
  id('visitor').setAttribute('visibility',group?'visible':'hidden')
  id('visitor').setAttribute('transform','translate('+(64+162.56*smooth((t-.6)/.65))+' 0)')
  id('head').setAttribute('transform','rotate('+(scene==='talk'?3*Math.sin(4*t):0)+' 0 147)')
  id('smile').setAttribute('d','M-16 189q16 '+(scene==='talk'?12+8*Math.sin(11*t):13)+' 32 0')
  id('clock').textContent=clock
  timeline.setAttribute('aria-valuetext',clock+' of 7 seconds')
  const travel=x=>'Crop travel '+Number((100*x).toFixed(1))+'%'
  id('baseTravel').textContent=travel(a)
  id('newTravel').textContent=travel(b)
  const text=describe(frames[timeline.valueAsNumber])
  if (id('status').textContent!==text) id('status').textContent=text
}
function stop() {
  cancelAnimationFrame(animation)
  animation=undefined
  play.textContent=timeline.valueAsNumber===end?'Replay':'Play'
}
function start() {
  stop()
  if (timeline.valueAsNumber===end) {
    timeline.value=0
    render()
  }
  const at=performance.now()-1000*timeline.valueAsNumber/fps
  play.textContent='Pause'
  function animate(now) {
    timeline.value=Math.round((now-at)*fps/1000)
    render()
    if (timeline.valueAsNumber===end) stop()
    else animation=requestAnimationFrame(animate)
  }
  animation=requestAnimationFrame(animate)
}
function refresh() {
  stop()
  width=widths[id('shape').value]
  document.querySelector('.frames').dataset.shape=id('shape').value
  offset.disabled=scene==='pair' || scene==='talk'
  const shift=offset.valueAsNumber
  const label=!shift?'Centered':Math.abs(shift)+'% '+(shift<0?'left':'right')
  id('amount').textContent=offset.disabled?'Preset':label
  offset.setAttribute('aria-valuetext',label)
  calculate()
  render()
}
for(const button of presets) button.addEventListener('click',()=>{
  scene=button.dataset.scene
  for(const item of presets) item.setAttribute('aria-pressed',String(button===item))
  timeline.value=end
  refresh()
  if (!reduced.matches) start()
})
for(const select of [id('compare'),id('shape')]) select.addEventListener('change',refresh)
offset.addEventListener('input',refresh)
timeline.addEventListener('input',()=>{stop();render()})
play.addEventListener('click',()=>animation===undefined?start():stop())
document.addEventListener('visibilitychange',stop)
reduced.addEventListener('change',stop)
refresh()
