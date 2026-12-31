// A rustic mantel with bonded brickwork, an arch in two courses and
// timber brackets. Use the occasional profile brick or header tile.
export function lodge({box,round,pin,pick}) {
  const cherry = 0xb61b13, russet = 0x982014, port = 0x741009, squash = 0xd2531c
  const earth = 0xa33613, clay = 0xc44418
  const blend = [cherry,russet,port,clay,russet,cherry,earth,port]
  const walnut = 0x4d1d0e, bark = 0x682c14, oak = 0x903811
  const soot = 0x281b19, brass = 0xe7a951, copper = 0xb5541e

  function brick(sign,left,y,w,style) {
    const x = sign*(left+w/2)
    const color = pick(blend)
    if (style === 0 && w >= 2) {
      // Offset seams in the two half courses of a masonry face.
      box(x,y,7.32,w,1.2,2.82,color)
      for (let k=0; k<2; k++) {
        for (let i=0; i<w;) {
          const a = Math.min(w-i,i || k ? 2 : 1)
          box(sign*(left+i+a*.5),y+.6*k,7.52,a,.6,.2,color)
          i += a
        }
      }
    } else if (style === 1 && w === 2) {
      box(x,y,7.18,2,1.2,2.68,port)
      box(x,y,7.58,2,1.2,.4,color)
    } else {
      box(x,y,7.5,w,1.2,3,color)
    }
  }

  for (const sign of [-1,1]) {
    for (let j=0; j<11; j++) {
      const w = (j%2 === 0) === (sign < 0) ? 4 : 2
      brick(sign,9,1.2*j,w,(7*j+sign+1)%5)
      brick(sign,9+w,1.2*j,6-w,(3*j+sign+2)%5)
    }

    // Wide arch blocks and a line of smaller projecting tapered tiles.
    for (let j=0; j<3; j++) box(sign*(j*3+1.5),9.6,7.5,3,3.6,3,pick(blend),0,2)
    const colors = [earth,clay,squash,clay,earth,russet,clay,squash,earth]
    for (let j=0; j<9; j++) {
      box(sign*(j+.5),9.6,7.84,1,1.2,.34,colors[j],2,2)
      box(sign*(j+.5),9.6,8.04,1,.34,.20,port,2,2)
    }
    for (let j=0; j<7; j++) {
      box(sign*9.7,1.2*j,7.84,1.4,1.2,.34,colors[8-j])
      box(sign*9.2,1.2*j,8.04,.4,1.2,.2,port)
    }
    for (let j=0; j<3; j++) {
      box(sign*9.8,8.4+j*.4,8.14-j*.12,1.6,.4,.64-j*.12,[earth,squash,clay][j])
    }

    // Timber corbels. The dark straps and their round rivets are
    // separate parts, clipped onto the front of the bracket.
    const x = sign*12.5
    box(x,9.2,7.9,1.6,.4,.4,walnut)
    box(x,9.6,8.2,2,.4,.7,bark)
    box(x,10,8.47,2.4,2.4,.97,walnut)
    box(x,10,8.87,1.6,2.4,.4,bark)
    for (const hand of [-1,1]) {
      round(x+hand*.99,11.2,8.66,.19,2.4,oak)
    }
    box(x,12.4,8.91,2.6,.4,1.41,walnut)
    box(x,12.8,9.08,3.2,.4,1.58,oak)
    box(x,13.2,9.22,3.2,.4,1.72,soot)
    for (const y of [10.32,12.08]) {
      box(x,y-.25,9.1,2.4,.5,.23,soot)
      for (const hand of [-1,1]) round(x+hand*.76,y,9.18,.18,.16,brass,4)
    }
  }

  for (let j=-2; j<=2; j++) {
    box(6*j,13.2,7.5,6,1.2,3,pick(blend))
    box(6*j,14.4,7.5,6,.4,3,walnut)
  }
  // Assemble the shelf around a recessed row of square dentils.
  box(0,13.6,8.07,30,.8,.57,walnut)
  for (let j=-7; j<=7; j++) {
    if (j === 0) continue
    box(j*2,13.6,8.68,1,.8,.61,j%2 ? oak : bark)
    if (Math.abs(j)>1 && Math.abs(j)<6) round(j*2,14,8.79,.29,.22,bark,4)
  }
  box(0,14.4,8.68,30,.4,1.18,oak)
  box(0,14.8,8.92,30,.4,4.42,walnut)
  for (let i=-2; i<=2; i++) box(i*6,15.2,9.34,6,.8,4.84,bark)
  for (let i=-3; i<=3; i++) box(i*4,16,9.48,4,.4,5,walnut)
  for (const side of [-1,1]) {
    box(14.5*side,16,9.48,1,.4,5,walnut)
    for (let i=0; i<4; i++) pin((11.5+i)*side,16.4,8.99,walnut)
  }

  // A little compass rose on the projecting keystone.
  box(0,12.8,8.73,3,1.6,.65,walnut)
  box(0,12.6,9.13,2.8,2,.4,port)
  round(0,13.6,9.31,.92,.36,copper,4)
  round(0,13.6,9.58,.74,.18,soot,4)
  for (let i=0; i<4; i++) {
    const angle = i*Math.PI*.5
    box(.422*Math.sin(angle),13.478+.422*Math.cos(angle),9.69,.245,.245,.11,brass,8)
  }
  round(0,13.6,9.72,.22,.28,brass,4)
}
