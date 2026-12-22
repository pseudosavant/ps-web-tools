// Sparse visual checks for the specific 1080p VCD windows in webcam.py.
// Coordinates are on 960 x 540 inspection views. Each window has 12
// foreground and 12 background points per selected frame. For moving
// hands, extra rows add two foreground and two background points.
const probes = [
  {
    fg: [[366,276], [592,282], [497,145], [450,330], [418,220], [838,415], [104,341], [490,472], [236,147], [691,171]],
    bg: [[225,287], [271,215], [334,187], [379,371], [672,316], [683,379], [870,205], [518,87], [642,15], [811,45]],
    extra: [[[416,145], [578,85], [595,147], [424,104]], [[412,145], [608,77], [590,128], [425,104]], [[410,135], [598,85], [565,124], [467,101]]]
  },
  {
    fg: [[221,275], [246,352], [508,295], [506,360], [282,158], [430,155], [340,290], [465,274], [335,384], [513,494], [149,476], [932,509]],
    bg: [[140,221], [170,295], [160,363], [233,406], [310,88], [448,94], [553,209], [555,384], [600,420], [702,282], [879,474], [709,479]]
  },
  {
    fg: [[448,229], [482,188], [541,146], [613,185], [489,275], [563,313], [620,305], [525,391], [677,385], [780,489], [486,476], [385,504]],
    bg: [[343,350], [408,215], [467,317], [447,359], [476,138], [541,99], [619,129], [660,236], [648,334], [756,360], [823,455], [226,391]]
  },
  {
    fg: [[530,189], [565,174], [549,242], [620,245], [573,289], [570,340], [448,370], [685,400], [481,492], [742,485]],
    bg: [[509,164], [658,252], [646,308], [454,303], [476,323], [719,360], [760,410], [802,475], [298,298], [841,135]],
    extra: [[[386,158], [365,282], [387,39], [451,153]], [[381,166], [364,282], [381,48], [458,172]], [[409,434], [612,497], [386,158], [365,282]]]
  }
]

export function landmarks(scene, frame, mask) {
  const p = probes[scene-1]
  const index = [0,3,7].indexOf(frame)
  if (!p || index < 0) return [0,0]
  if (mask.length !== 1920*1080*4) throw Error('VCD landmarks need a 1080p mask')
  const extra = p.extra?.[index] ?? []
  let sum = 0, count = 0
  function add(points, target) {
    for (const [x,y] of points) {
      // Average error in the 4 x 4 square around the inspected point.
      for (let j = 2*y-2; j < 2*y+2; j++) {
        for (let i = 2*x-2; i < 2*x+2; i++) {
          sum += Math.abs(mask[(1920*j+i)*4] - target)
          count++
        }
      }
    }
  }
  add(p.fg.concat(extra.slice(0,2)),255)
  add(p.bg.concat(extra.slice(2)),0)
  return [sum,count]
}
