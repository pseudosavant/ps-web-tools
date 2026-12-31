// All three builds use the same 30-stud span and 41-plate height.
// BrickLink design numbers and available colors are listed in PARTS.md.
export const colors = {
  black:0x171616, red:0xc11d12, wine:0x811012, orange:0xb74919,
  brown:0x732f15, dark:0x432113, blue:0x102e45, teal:0x008783,
  gold:0xe6b24e, metal:0xe7af55, tan:0xe9cc96, sand:0xb0936e,
  white:0xfffbee, green:0x193d31
}

const bricks = {
  '1x2':3004,'1x3':3622,'1x4':3010,'1x6':3009,
  '2x2':3003,'2x3':3002,'2x4':3001,'2x6':2456
}
const plates = {
  '1x1':3024,'1x2':3023,'1x3':3623,'1x4':3710,'1x6':3666,'1x10':4477,
  '2x2':3022,'2x3':3021,'2x4':3020,'2x6':3795,'2x10':3832,
  '4x4':3031,'4x6':3032
}
const tiles = {
  '1x1':3070,'1x2':3069,'1x4':2431,'1x6':6636,
  '2x2':3068,'2x4':87079
}

// Horizontal parts use the center of the span in studs, the bottom
// course in plates and the front edge in studs. The face of the wall
// is at 7.5. Omit studs hidden by the next course.
export function mantel({box,round,pin,part}) {
  function size(w,d) {
    return Math.min(w,d)+'x'+Math.max(w,d)
  }
  function piece(id,x,y,z,w,h,d,color,turn=0) {
    part?.(id,x,y,z,w,h,d,color,turn)
    box(x,y,z,w,h,d,color,turn ? 9 : 0,0,turn)
  }
  function brick(x,row,w,d,color,z=7.5) {
    piece(bricks[size(w,d)],x,row*.4,z,w,1.2,d,color)
  }
  function plate(x,row,w,d,color,z=7.5) {
    piece(plates[size(w,d)],x,row*.4,z,w,.4,d,color)
  }
  function masonry(x,row,color) {
    // 98283 is one molded part. Its front has two courses separated
    // by a shallow groove and a vertical joint in the upper course.
    const y = row*.4
    part?.(98283,x,y,7.5,2,1.2,1,color)
    box(x,y,7.41,2,1.2,.91,color)
    box(x,y,7.5,2,.59,.09,color)
    for (const hand of [-1,1]) box(x+hand*.5,y+.61,7.5,.985,.59,.09,color)
  }
  function column(x,row,color) {
    // Narrow foot and shoulder of a round 1 x 1 brick (3062).
    const y = row*.4
    part?.(3062,x,y,8.5,1,1.2,1,color)
    round(x,y+.1,8,.39,.2,color)
    round(x,y+.7,8,.49,1,color)
  }
  function bow(color,lining) {
    // A pair of 2339 bows in each of the three planes. Their one-stud
    // feet sit on the piers. Two plate courses close the span between
    // the crowns, with a cross-bond immediately above in the cornice.
    for (const side of [-1,1]) for (const z of [5.5,6.5,7.5]) {
      const shade = z === 7.5 ? color : lining
      part?.(2339,side*7.5,8.4,z,5,4.8,1,shade)
      box(side*7.5,8.4,z,5,4.8,1,shade,0,2)
    }
    plate(0,31,10,1,color)
    plate(0,31,10,2,color,6.5)
    plate(0,32,10,2,color)
    plate(0,32,10,1,lining,5.5)
  }

  // The four front studs on each 22885 lie on a 2 x 2 square. Use the
  // bottom-left corner of that grid for panel layouts. Layers advance
  // outward one plate at a time. Every exposed stud gets a cap.
  function mount(x,row,color) {
    piece(22885,x,row*.4,7.5,2,2,1,color)
  }
  function tile(x,y,w,h,color,layer=1,turn=0) {
    piece(tiles[size(w,h)],x,y,7.5+.4*layer,w,h,.4,color,turn)
  }
  function backing(x,y,w,h,color,layer=1) {
    piece(plates[size(w,h)],x,y,7.5+.4*layer,w,h,.4,color)
  }
  function dot(x,y,color,layer=1) {
    const z = 7.5+.4*layer
    part?.(98138,x,y-.5,z,1,1,.4,color)
    round(x,y,z-.2,.49,.4,color,4)
  }
  function medallion(x,y,color,center,layer=1,diamond=false) {
    const z = 7.5+.4*layer
    part?.(18674,x,y-1,z,2,2,.4,color)
    round(x,y,z-.2,.99,.4,color,4)
    if (diamond) tile(x,y-.5,1,1,center,layer+1,Math.PI/4)
    else dot(x,y,center,layer+1)
  }
  function mosaic(x,y,quarter,a,b) {
    // Two opposed 35787 triangular tiles share a pair of diagonal studs.
    for (let i=0;i<2;i++) {
      const turn = ((quarter+2*i)%4)*Math.PI/2
      const color = i ? b : a
      part?.(35787,x,y,7.9,2,2,.4,color,turn)
      box(x,y,7.9,2,2,.4,color,10,0,turn)
    }
  }

  function strip(widths,draw) {
    let x = -15
    for (const width of widths) {
      draw(x+width/2,width)
      x += width
    }
  }
  function cornice(body,rim,lip,top) {
    // Rear beams bridge the seams of the arch. The staggered cap ties
    // the outward-facing bricks to the supporting wall behind them.
    const bond = [6,6,6,6,6], offset = [4,6,4,6,4,6]
    strip(bond,(x,w)=>brick(x,33,w,2,body,6.5))
    strip(offset,(x,w)=>plate(x,36,w,2,body,6.5))
    strip(bond,(x,w)=>plate(x,37,w,2,body,6.5))
    for (let i=-14;i<=14;i+=2) mount(i,33,body)
    strip(bond,(x,w)=>plate(x,38,w,4,rim,8.5))
    strip(offset,(x,w)=>{
      plate(x,39,w,1,lip,5.5)
      plate(x,39,w,4,lip,9.5)
    })
    for (const z of [6.5,8.5]) {
      const span = [2,4,4,4,4,4,4,4]
      if (z === 8.5) span.reverse()
      strip(span,(x,w)=>piece(tiles[size(w,2)],x,16,z,w,.4,2,top))
    }
    strip([4,6,4,6,6,4],(x,w)=>{
      if (Math.abs(x) < 13) piece(tiles[size(w,1)],x,16,9.5,w,.4,1,top)
      else {
        plate(x,40,w,1,top,9.5)
        for (let j=0;j<w;j++) pin(x+j-1.5,16.4,9,top)
      }
    })
  }
  return {brick,plate,masonry,column,bow,mount,tile,backing,dot,medallion,mosaic,cornice}
}
