import { colors, mantel } from './mantel.js'

// Pale columns, paired scroll capitals and green inlay.
export function chateau(draw) {
  const {brick,plate,column,bow,mount,tile,backing,dot,medallion,mosaic,cornice} = mantel(draw)
  const {white,tan,sand,green,gold,brown} = colors

  for (const side of [-1,1]) {
    const x = side*13
    // A pair of 1 x 4 tiles stands on end at each jamb. Behind these
    // the shorter return steps back one stud at the arch shoulder.
    plate(side*10,0,2,3,tan)
    for (const row of [1,11]) {
      for (const base of [row,row+5]) mount(side*10,base,tan)
      for (const base of [row,row+3,row+6]) brick(side*10,base,2,2,tan,6.5)
      plate(side*10,row+9,2,2,tan,6.5)
      tile(side*9.5,row*.4,1,4,tan)
      tile(side*10.5,row*.4,1,4,white)
    }
    for (const row of [21,24,27,30]) brick(side*10.5,row,1,3,tan)
    for (const row of [0,3,6]) {
      brick(x,row,4,2,tan,6.5)
      brick(x,row,4,1,row === 3 ? sand : tan)
    }
    for (const row of [9,10]) {
      plate(side*12,row,2,3,tan)
      plate(side*14,row,2,3,tan)
    }

    // Four flutes made of stacked round bricks. The base projects
    // by one stud, clearing the spare wood and the tools below.
    plate(x,11,4,4,white,8.5)
    for (const row of [12,25]) {
      plate(x,row,4,2,tan,6.5)
      for (const dx of [-1,1]) plate(x+dx,row,2,2,gold,8.5)
    }
    for (const row of [13,16,19,22]) {
      brick(x,row,4,2,tan,6.5)
      brick(x,row,4,1,sand)
      for (const dx of [-1.5,-.5,.5,1.5]) column(x+dx,row,white)
    }
    for (const row of [26,27]) plate(x,row,4,4,white,8.5)
    brick(x,28,4,2,tan,6.5)
    for (const row of [31,32]) plate(x,row,4,2,tan,6.5)
    for (const dx of [-1,1]) {
      mount(x+dx,28,tan)
      backing(x+dx,11.2,2,2,brown)
      medallion(x+dx,12.2,white,gold,2)
    }
  }
  bow(white,tan)
  cornice(tan,sand,tan,white)

  for (const side of [-1,1]) {
    // The two halves of the inlay point toward the central rosette.
    for (let i=0;i<4;i++) {
      const quarter = (i%2 ? 1 : 2)
      mosaic((2+2*i)*side,13.2,side > 0 ? quarter : 5-quarter,i%2 ? gold : tan,green)
      const x = (11.5+i)*side
      if (i%2) tile(x,13.2,1,2,white)
      else {
        backing(x,13.2,1,2,tan)
        tile(x,13.2,1,2,white,2)
      }
    }
    medallion(side*10,14.2,green,gold)
  }
  backing(0,13.2,2,2,gold)
  medallion(0,14.2,brown,white,2,true)
}
