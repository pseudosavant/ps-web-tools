import { colors, mantel } from './mantel.js'

// Angled tile pairs make the palmettes and repeat across the sunburst.
// The pearl gold around the opening turns each corner one stud at a time.
export function deco(draw) {
  const {brick,plate,mount,tile,backing,dot,medallion,mosaic,cornice} = mantel(draw)
  const {black,blue,teal,gold,metal} = colors
  for (const side of [-1,1]) {
    const x = side*13
    for (const row of [0,3,6,9,13,16,19]) brick(side*12,row,6,2,blue,6.5)
    for (const row of [12,22]) plate(side*12,row,6,2,blue,6.5)
    brick(side*12,0,6,1,blue)
    for (const row of [3,6,9]) brick(x,row,4,1,row === 6 ? teal : blue)
    plate(x,12,4,1,teal)

    // Two upright pairs of long tiles run up the inner jamb.
    for (const row of [3,13]) {
      mount(side*10,row,teal)
      mount(side*10,row+5,teal)
      tile(side*9.5,row*.4,1,4,gold)
      tile(side*10.5,row*.4,1,4,teal)
    }
    for (const dx of [-1,1]) {
      for (const row of [13,18,23,28]) mount(x+dx,row,blue)
      for (let i=0;i<3;i++) {
        // The shared diagonal slopes upward toward the middle.
        const hue = [teal,gold,teal][i]
        mosaic(x+dx,7.2+2*i,dx < 0 ? 1 : 0,hue,blue)
      }
    }
    tile(x,5.2,4,1,blue)
    backing(x,6.2,4,1,teal)
    tile(x,6.2,4,1,gold,2)

    // Each new course overhangs a brick below. The inner stripe of
    // 1 x 1 and 1 x 2 gold plates steps inward with the supports.
    for (let j=0;j<3;j++) {
      const row = 23+3*j, left = 8-j
      const width = j === 2 ? 6 : 3+j
      brick((left+width/2)*side,row,width,2,blue,6.5)
      const span = 15-left-width
      brick((15-span/2)*side,row,span,2,blue,6.5)
      plate((left+1)*side,row,2,1,gold)
      plate((left+2.5+j*.5)*side,row,1+j,1,teal)
      for (const base of [row+1,row+2]) {
        plate((left+.5)*side,base,1,1,gold)
        plate((left+2+j*.5)*side,base,2+j,1,teal)
      }
    }
    plate(side*6.5,32,1,1,gold)
    plate(side*9,32,4,1,teal)
    plate(side*3,32,6,1,gold)
  }

  for (let x=-12;x<=12;x+=6) plate(x,32,6,2,blue,6.5)
  cornice(blue,teal,blue,black)
  for (const side of [-1,1]) {
    mosaic(side*2,13.2,side > 0 ? 0 : 1,gold,blue)
    mosaic(side*4,13.2,side > 0 ? 0 : 1,teal,blue)
    for (const y of [13.2,14.2]) {
      tile(side*8,y,6,1,y === 13.2 ? teal : blue)
    }
    const x = side*13
    backing(x,13.2,4,2,blue)
    for (const dx of [-1.5,-.5,.5,1.5]) dot(x+dx,13.7,Math.abs(dx)>1 ? gold : teal,2)
    tile(x,14.2,4,1,teal,2)
  }
  backing(0,13.2,2,2,gold)
  medallion(0,14.2,blue,metal,2,true)
}
