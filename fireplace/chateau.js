// An ivory mantel with fluted piers, scroll capitals and a laurel frieze.
// Dimensions are in stud pitches, with three plates to the brick.
export function chateau({box,round,pin}) {
  const pearl = 0xfffbef, ivory = 0xf6e6c2, biscuit = 0xe3c994
  const sand = 0xc3a67e, bronze = 0x99602d, gold = 0xe2ae49
  const umber = 0x67412e, moss = 0x405348

  // Round tiles and studs facing the viewer. Specify the mounting plane
  // so a stack stays together even where it projects from the stonework.
  function button(x,y,z,r,d,color) {
    round(x,y,z+.5*d,r,d,color,4)
  }

  for (const side of [-1,1]) {
    const pier = side*12.5
    for (let i=0; i<11; i++) {
      const w = i%2 ? 4 : 2
      box(side*(9+w/2),1.2*i,7.5,w,1.2,3,i%3 ? biscuit : sand)
      box(side*(12+w/2),1.2*i,7.5,6-w,1.2,3,biscuit)
    }
    // Narrow inner jambs continue the two bands of the arch.
    for (let j=0; j<4; j++) {
      box(side*9.2,2.4*j,7.88,.4,2.4,.38,sand)
      box(side*9.7,2.4*j,8.08,.6,2.4,.58,ivory)
    }
    box(side*9.7,8.4,8.32,1.4,.4,.24,pearl)
    box(side*9.7,8.8,8.28,1.4,.4,.20,gold)
    box(side*9.7,9.2,8.48,1.4,.4,.40,ivory)

    // The structural arch and its projecting ring use the same spring
    // line. Short wedge tiles at the shoulders meet longer crown tiles.
    for (const x of [1.5,4.5,7.5]) box(side*x,9.6,7.5,3,3.6,3,biscuit,0,2)
    for (let i=0; i<6; i++) {
      const x = side*(.75+1.5*i)
      box(x,9.6,7.88,1.5,.32,.38,sand,2,2)
      box(x,9.92,8.08,1.5,.48,.58,i%2 ? ivory : pearl,2,2)
    }

    // Start the projecting column base just above the stack of wood.
    // Round bars on the shadowed backing leave deep flutes between them.
    box(pier,4.4,8.35,4,.4,.85,ivory)
    box(pier,4.8,8.17,4,.4,.67,gold)
    box(pier,5.2,7.64,4,5.6,.14,sand)
    for (const j of [-1.5,-.5,.5,1.5]) {
      const x = pier+j
      round(x,5.4,8.08,.44,.4,ivory)
      round(x,8,8.08,.345,4.8,pearl)
      round(x,10.6,8.08,.44,.4,ivory)
    }
    box(pier,10.8,8.24,4,.4,.74,gold)
    box(pier,11.2,8.48,4,.4,.98,pearl)

    // Build each volute from eccentric round tiles. The mirrored
    // offsets curl the pair inward around a pendant lozenge.
    box(pier,11.6,7.96,4,1.6,.46,sand)
    for (const hand of [-1,1]) {
      const x = pier+hand*1.2
      button(x,12.4,7.96,.79,.28,pearl)
      button(x+hand*.09,12.36,8.24,.58,.14,bronze)
      button(x+hand*.03,12.29,8.38,.45,.14,ivory)
      button(x-hand*.04,12.34,8.52,.29,.13,gold)
    }
    box(pier,12.12,8.16,.56,.56,.20,ivory,8)
    box(pier,13.2,8.48,4.5,.4,.98,ivory)
    box(pier,13.6,8.60,5,.4,1.1,pearl)

    // A half-stud offset sets the dentils between the vertical flutes.
    box(pier,14,8,5,1.2,.5,bronze)
    for (let j=-2; j<=2; j++) box(pier+j,14,8.6,.66,1.2,.6,ivory)
  }

  // Cross-bond the two courses behind the mantel and the green inlay.
  for (let j=-2; j<=2; j++) box(j*6,13.2,7.5,6,1.2,3,biscuit)
  for (let j=-3; j<=3; j++) box(j*4,14.4,7.5,4,.8,3,sand)
  for (const side of [-1,1]) box(side*14.5,14.4,7.5,1,.8,3,sand)
  for (const side of [-1,1]) {
    for (const x of [2.5,7.5]) {
      box(side*x,13.6,7.92,5,1.2,.42,moss)
      box(side*x,14.8,8.28,5,.4,.78,ivory)
    }
    // Two rows of angled leaves clip onto the horizontal gold stem.
    round(side*5.54,14.2,8.02,.10,7.08,gold,3)
    for (let i=0; i<6; i++) {
      for (const hand of [-1,1]) {
        const x = side*(2.6+i*1.16)
        box(x,14.06+hand*.31,8.34,.81,.28,.22,i%2 ? ivory : gold,9,0,hand*side*.40)
      }
    }
    button(side*9.5,14.2,7.92,.42,.23,ivory)
    button(side*9.5,14.2,8.15,.25,.2,gold)
  }

  // The rosette bridges the seam in the frieze. Eight round petals sit
  // inside a gold bezel, with a raised pair of tiles forming the centre.
  box(0,13.6,8.32,4,1.2,.4,bronze)
  button(0,14.08,8.32,1.34,.20,gold)
  button(0,14.08,8.52,1.16,.16,umber)
  for (let i=0; i<8; i++) {
    const a = i*Math.PI/4
    button(.82*Math.cos(a),14.08+.82*Math.sin(a),8.68,.30,.21,pearl)
  }
  button(0,14.08,8.68,.49,.28,gold)
  button(0,14.08,8.96,.30,.18,ivory)

  // A broad projecting shelf, with just the end studs exposed.
  box(0,15.2,8.32,30,.4,4,bronze)
  box(0,15.6,8.78,30,.4,4.5,ivory)
  for (let j=-2; j<=2; j++) box(j*6,16,9.20,6,.4,5,pearl)
  for (const side of [-1,1]) {
    for (let j=0; j<4; j++) pin(side*(11.5+j),16.4,8.70,pearl)
  }
}
