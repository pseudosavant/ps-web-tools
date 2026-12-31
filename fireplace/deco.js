// A stepped proscenium with a sunrise over the opening. The dark tiles
// show through between the ribs of the two gold and turquoise palmettes.
export function deco({box,round,pin}) {
  const ink = 0x101b2b, marine = 0x113956, petrol = 0x006078
  const jade = 0x008986, aqua = 0x61cdbc, gold = 0xffc458, bronze = 0xae6425
  const sides = [-1,1]

  // Bars mounted on a single forward-facing stud can swivel in the wall.
  function vane(x,y,angle,width,length,z,color) {
    box(x,y-.5*length,z,width,length,.4,color,9,0,angle)
  }

  for (const side of sides) {
    // Stagger the bond through the piers. Leave the base flush behind
    // the woodpile and fire irons.
    for (let i=0; i<8; i++) {
      const w = i%2 ? 2 : 4
      box((9+w*.5)*side,1.2*i,7.5,w,1.2,3,petrol)
      box((12+w*.5)*side,1.2*i,7.5,6-w,1.2,3,marine)
    }
    box(12*side,9.6,7.5,6,.8,3,petrol)
    for (const [y,h] of [[0,3.2],[3.2,3.2],[6.4,4]]) {
      box(9.2*side,y,7.9,.4,h,.4,gold)
      box(9.9*side,y,7.9,1,h,.4,jade)
    }
    // A grille tile at each joint in the upright strip.
    for (const y of [2.4,6.4]) {
      box(9.9*side,y,8,1,1.6,.1,marine)
      for (let i=0; i<4; i++) box(9.9*side,y+.08+i*.4,8.29,1,.24,.29,petrol)
    }

    // Turn the gold line around each setback with two sideways plates.
    for (let i=0; i<3; i++) {
      const x = 8-i, y = 10.4+.8*i
      box((x+1)*side,y,7.5,2,.8,3,petrol)
      box((8.5+x*.5)*side,y,7.5,13-x,.8,3,marine)
      box((x+.7)*side,y,7.9,1.4,.4,.4,gold)
      box((x+.2)*side,y+.4,7.9,.4,.4,.4,gold)
      box((x+.9)*side,y+.4,7.9,1,.4,.4,jade)
      box((x+1.9)*side,y,7.9,1,2.4-.8*i,.4,petrol)
      round((x+1.9)*side,y+.4,8.06,.31,.32,jade,4)
    }

    // A recessed panel framed by two rods with gold collars.
    const x = 12.6*side
    for (const [y,w,z,color] of [
      [4.4,4.4,8.3,ink],[4.8,4.4,8.2,bronze],[5.2,4,8.1,petrol],
      [11.6,4,8.1,petrol],[12,4.4,8.2,bronze],[12.4,4.4,8.3,ink]
    ]) box(x,y,z,w,.4,z-7.5,color)
    box(x,5.6,7.9,4,6,.4,ink)
    for (const hand of sides) {
      const edge = x+1.8*hand
      round(edge,8.6,8.18,.2,5.2,petrol)
      for (const y of [5.8,11.4]) round(edge,y,8.18,.28,.4,gold)
      for (let i=0; i<3; i++) {
        vane(x+.9*hand,7.2+1.2*i,-hand*.7854,.4,1.58,8.3,[jade,aqua,gold][i])
      }
      round(x+hand,11.02,8.1,.34,.4,jade,4)
    }
    round(x,8.4,8.08,.18,5.6,gold)
    round(x,10.7,8.39,.49,.26,bronze,4)
    round(x,10.7,8.6,.3,.16,aqua,4)

    // The horizontal grille behind the fan repeats the steps below.
    box(7.5*side,12.8,7.5,7,2.4,3,marine)
    box(13*side,12.8,7.5,4,2.4,3,petrol)
    box(3.2*side,12.8,7.9,6.4,.4,.4,gold)
    for (let i=0; i<3; i++) {
      const start = 3+i
      box((start+10)*.5*side,13.2+i*.4,7.9,10-start,.4,.4,[jade,petrol,jade][i])
    }
    box(x,12.8,8.3,4,.4,.8,petrol)
    box(x,13.2,8.1,3,1.2,.6,ink)
    for (let i=-1; i<=1; i++) {
      round(x+i,13.8,8.28,.48,.36,i ? bronze : gold,4)
      round(x+i,13.8,8.56,.3,.2,i ? gold : jade,4)
    }
    box(x,14.4,8.3,4,.4,.8,petrol)
    box(x,14.8,8.6,5,.4,1.1,ink)
  }

  // The pearl-gold disk locks the lower ends of the seven fan blades.
  box(0,12.8,7.5,8,2.4,3,ink)
  for (let i=-3; i<=3; i++) {
    const angle = i*.38
    const length = [1.1,1.2,1.62,2][Math.abs(i)]
    const radius = 1.04+.5*length
    vane(radius*Math.sin(angle),12.95+radius*Math.cos(angle),-angle,.4,length,7.9,i%2 ? aqua : gold)
  }
  round(0,13.72,8.08,.91,.36,bronze,4)
  round(0,13.72,8.38,.68,.24,gold,4)
  round(0,13.72,8.59,.3,.18,jade,4)

  box(0,15.6,9,6,.4,4.5,bronze)
  for (const side of sides) {
    for (const x of [6,12]) box(x*side,15.6,9,6,.4,4.5,bronze)
    for (let i=0; i<3; i++) {
      box((i*5+2.5)*side,15.2,8.5,5,.4,4,petrol)
      box((i*5+2.5)*side,16,9.5,5,.4,5,ink)
    }
    for (let i=0; i<4; i++) pin(side*(11.5+i),16.4,8.95,ink)
  }
}
