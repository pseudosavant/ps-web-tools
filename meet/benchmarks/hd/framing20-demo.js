import { tracker } from './framing20.js'

const id = name=>document.getElementById(name)
const slider = id('position')
let track, next, timeout, frame

function update(value) {
  clearTimeout(timeout)
  slider.value = value
  const offset = value-50
  id('person').setAttribute('transform','translate('+(value*6.4)+' 0)')
  id('offset').value = offset === 0 ? 'Centered' : Math.abs(offset)+'% '+(offset<0?'left':'right')
  // Run only while the control may change the view.
  cancelAnimationFrame(frame)
  const end = performance.now()+12000
  function paint(now) {
    const x = Number(slider.value)/100
    const sample = now>=next ? [{ x, score:1, l:x-.11, r:x+.11 }] : undefined
    if (sample) next = now+198
    const { center } = track(now/1000,sample)
    id('follow').setAttribute('viewBox',(center*640-180)+' 0 360 360')
    if (now<end) frame = requestAnimationFrame(paint)
  }
  frame = requestAnimationFrame(paint)
}
function reset() {
  track = tracker()
  next = 0
  update(50)
}
slider.addEventListener('input',()=>update(slider.valueAsNumber))
id('shift').addEventListener('click',()=>update(slider.valueAsNumber>50?36:64))
id('glance').addEventListener('click',()=>{
  const was = slider.valueAsNumber
  update(was>50?36:64)
  timeout = setTimeout(()=>update(was),800)
})
id('reset').addEventListener('click',reset)
reset()
