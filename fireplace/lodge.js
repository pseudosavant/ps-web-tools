import { colors, mantel } from './mantel.js'

// A rustic mantel with bonded brickwork and timber corbels. Courses
// count plates from the hearth. The front ornaments use stud spacing.
export function lodge(draw) {
  const {brick,plate,masonry,bow,mount,tile,backing,dot,medallion,cornice} = mantel(draw)
  const {red,wine,orange,brown,dark,black,gold,metal} = colors
  const blend = [wine,red,wine,orange,red,wine,brown]
  for (const side of [-1,1]) {
    for (let j=0;j<7;j++) {
      const row = 3*j
      if (j === 2 || j === 5) {
        // Turn the headers across the full depth to tie the two skins.
        for (const x of [10,12,14]) brick(side*x,row,2,3,draw.pick(blend))
      } else {
        brick(side*12,row,6,2,brown,6.5)
        const left = (j%2 === 0) === (side > 0)
        brick(side*(left ? 13 : 11),row,4,1,draw.pick(blend))
        const x = side*(left ? 10 : 14)
        if (j%3) masonry(x,row,side < 0 ? wine : orange)
        else brick(x,row,2,1,draw.pick(blend))
      }
    }

    // The first stud supports the foot of the arch. Two stacked
    // side-stud bricks carry the wooden bracket above the spares.
    const x = side*13
    for (const row of [21,24,27]) {
      brick(side*11,row,2,3,draw.pick(blend))
      brick(side*14.5,row,1,3,draw.pick(blend))
      brick(x,row,2,2,brown,6.5)
    }
    plate(side*11,30,2,3,wine)
    plate(side*14.5,30,1,3,wine)
    plate(x,30,2,2,brown,6.5)
    for (const row of [21,26]) mount(x,row,brown)
    backing(x,8.4,2,4,dark)
    for (const hand of [-1,1]) tile(x+hand*.5,9.4,1,2,brown,2)
    for (const y of [8.4,11.4]) {
      backing(x,y,2,1,black,2)
      for (const hand of [-1,1]) dot(x+hand*.5,y+.5,gold,3)
    }
    for (const row of [31,32]) {
      plate(side*10.5,row,1,3,wine)
      plate(x,row,4,4,row === 31 ? brown : black,8.5)
    }
  }

  bow(brown,dark)
  cornice(brown,black,brown,dark)

  // Recess alternate tiles into the fascia. A single stud on the
  // round tile in the middle lets the gold square turn 45 degrees.
  for (const side of [-1,1]) {
    for (let j=2;j<15;j++) {
      const x = (j+.5)*side
      if (j%2) tile(x,13.2,1,2,dark)
      else {
        backing(x,13.2,1,2,brown)
        tile(x,14.2,1,1,brown,2)
        dot(x,13.7,j > 10 ? gold : dark,2)
      }
    }
    backing(side*1.5,13.2,1,2,wine)
    tile(side*1.5,13.2,1,2,wine,2)
  }
  backing(0,13.2,2,2,wine)
  medallion(0,14.2,black,metal,2,true)
}
