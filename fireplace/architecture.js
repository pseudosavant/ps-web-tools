// Dimensions measured in the wide material maps. Each projective texture
// covers a 16:9 field at 1672 by 941. The simulation uses firebox heights.
export const rooms = {
  brick: {cx:828, floor:775, unit:413, radius:370, top:369, arch:44,
    surround:600, shelf:[154,1519,153,241], step:[191,1473,808,884], sheen:.13, lining:.963,
    relief:[[270,373,242,432,.72],[1295,1402,242,432,.72],[1261,1440,75,154,.63]]},
  stone: {cx:831, floor:753, unit:420, radius:388, top:378, arch:0,
    surround:715, shelf:[145,1534,150,273], step:[61,1614,811,892], sheen:.09, lining:.85,
    relief:[[339,1332,277,379,.61],[115,155,154,276,.79],[790,870,154,276,.79],[1517,1559,154,276,.79]]},
  steel: {cx:834, floor:717, unit:371, radius:370, top:392, arch:0,
    surround:600, shelf:[69,1607,236,282], step:[13,1659,764,835], sheen:.88, lining:.947,
    relief:[[350,1321,290,727,.565],[460,1208,386,720,.6]]},
  stove: {cx:834, floor:787, unit:389, radius:299, top:417, arch:0,
    surround:592, shelf:[157,1501,139,180], step:[132,1544,855,899], sheen:.57, lining:.92,
    relief:[[234,398,185,792,.68],[1265,1431,185,792,.68],[383,1280,178,304,.63],
      [452,1215,306,787,.59],[733,940,17,139,.65]]}
}

// The block fireplace fills the frame from its shelf to the tiled floor.
rooms.toy = {...rooms.brick,cx:836,floor:777,unit:515,radius:435,top:216,arch:120}

// The clearing shares the hearth's perspective but has no wall, lintel
// or raised step. The front of the stone ring leaves a path for the mouse.
export const clearing = {cx:836, floor:759, unit:394, radius:836, top:0, arch:0,
  sheen:0, step:[0,1672,759,835], ground:.064}

export const spaceFor = scene => scene === 'evergreen' ? clearing : rooms[scene]

// Screen in the unit-square room, then a calibrated perspective crop into
// hearth space. Use the same transforms for the mesh and shaders.
export function frame(lens, plate, width, height, settings, scene) {
  const {cx,floor,unit,radius,top} = spaceFor(scene)
  const w = Math.max(width,height * 16/9) * settings.zoom / 100
  const h = w * 9/16
  const pixels = h * unit / 941
  lens[0] = width / pixels
  lens[1] = height / pixels
  lens[2] = ((w - width) * settings.frameX / 100 - w * cx / 1672) / pixels
  lens[3] = ((h - height) * settings.frameY / 100 - h * (1 - floor / 941)) / pixels
  plate[0] = cx / 1672
  plate[1] = 1 - floor / 941
  plate[2] = unit / 941
  plate[3] = radius / unit
  return (floor - top) / unit
}

// The blend into the lining ends .052 units inside the opening.
// The farthest horizontal edge lies under the lowest part of the arch.
export function insideOpening(lens, plate, opening, scene) {
  const edge = Math.max(Math.abs(lens[2]),Math.abs(lens[2]+lens[0]))
  if (edge > plate[3] - .053 || lens[3] < .053) return false
  const {arch,unit} = rooms[scene]
  return lens[3] + lens[1] < opening - arch/unit * (edge/plate[3])**2 - .053
}

const clamp = x => Math.max(0,Math.min(1,x))
const W = 320, H = 180
const depth = z => Math.round(clamp((z + .7) / 2.5) * 255)

// The brass stand, wood basket and pot project beyond the masonry in the
// brick room. Rounded profiles produce changing highlights and cast shadows
// on the painted wall while retaining the fine grain of the material map.
function brickObjects(x,y,z) {
  function rounded(cx,cy,rx,ry,back,front) {
    const d = 1 - ((x-cx)/rx)**2 - ((y-cy)/ry)**2
    if (d > 0) z = Math.max(z,back + front * Math.sqrt(d))
  }
  if (y < 154 && x < 380) {
    rounded(299,122,49,46,.48,.18)
    if (y > 73 && y < 103) rounded(298,91,34,30,.49,.17)
    rounded(272,113,42,32,.4,.16)
  }
  if (x < 250 && y > 550) {
    rounded(75,690,165,74,.53,.29)
    rounded(93,634,51,71,.44,.25)
    rounded(169,623,47,67,.48,.24)
    if (y > 650 && y < 853) {
      rounded(88,738,158 - .18*(y-650),135,.6,.39)
    }
  }
  if (x > 1450 && y > 346) {
    rounded(1561,824,75,30,.52,.22)
    for (const [cx,cy] of [[1507,384],[1554,365],[1594,397]]) {
      rounded(cx,cy,19,19,.46,.19)
      if (y > cy && y < 798 && Math.abs(x-cx)<7) z = Math.max(z,.51)
    }
    rounded(1507,738,31,56,.54,.21)
    rounded(1586,738,23,55,.48,.13)
  }
  return z
}

// Intersect the camera rays with the firebox, the front and underside
// of the mantel, the surround, the hearth slab and the floor. The visible
// faces form a connected mesh. Z increases toward the camera at z = 3.1.
function surface(room, sx, sy) {
  const {cx, floor, unit, radius, top, arch, shelf, step, surround} = room
  const dx = Math.abs(sx - cx)
  const y = (floor - sy) / unit
  const ceiling = top + arch * (dx / radius) ** 2
  const floorZ = 3.1 * (1 - .413 / Math.max(.1,.5 - y))
  if (dx < radius && sy > ceiling && sy < floor) {
    const sideZ = 3.1 - 2.56 * radius / Math.max(1,dx)
    const lintelZ = 3.1 - 2.56 * (floor - ceiling - .5 * unit) / Math.max(1, floor - sy - .5 * unit)
    return Math.max(-.65, sideZ, floorZ, lintelZ)
  }
  if (sx >= step[0] && sx <= step[1] && sy >= floor && sy <= step[3]) {
    const edge = (step[2] - floor) / unit
    return Math.min(floorZ,3.1 - 1.28 / (.5 + edge))
  }
  if (sy > step[3]) {
    const kept = 1.28 * (.5 + (step[3]-floor) / unit) / (.5 + (step[2]-floor) / unit)
    return 3.1 - kept / (.5 - y)
  }
  let z = dx < surround && sy > shelf[2] ? .54 : .1
  if (sx >= shelf[0] && sx <= shelf[1] && sy >= shelf[2] && sy <= shelf[3] + 16) {
    const bevel = clamp(Math.min((sx-shelf[0])/9,(shelf[1]-sx)/9,(sy-shelf[2]+4)/9,(shelf[3]+16-sy)/16))
    z = .54 + .31 * bevel
  }
  for (const [l,r,t,b,front] of room.relief) {
    if (sx >= l && sx <= r && sy >= t && sy <= b) {
      z = Math.max(z,.54 + (front - .54) * clamp(Math.min(sx-l,r-sx,sy-t,b-sy)/10))
    }
  }
  return room === rooms.brick ? brickObjects(sx,sy,z) : z
}

export function architecture(name) {
  const room = rooms[name]
  const vertices = new Float32Array((W+1)*(H+1)*6)
  const indices = new Uint16Array(W*H*6)
  const heights = new Uint8Array((W+1)*(H+1))
  let k = 0, j = 0
  for (let y = 0; y <= H; y++) {
    for (let x = 0; x <= W; x++) {
      const u = x/W, v = y/H, sx = u*1672, sy = (1-v)*941
      const z = surface(room,sx,sy)
      const f = 1 - z/3.1
      const i = y*(W+1) + x
      vertices[k++] = (sx - room.cx) / room.unit * f
      vertices[k++] = .5 + ((room.floor - sy) / room.unit - .5) * f
      vertices[k++] = z
      vertices[k++] = u
      vertices[k++] = v
      vertices[k++] = room.sheen
      heights[i] = depth(z)
    }
    if (y === 0) continue
    // Merge coplanar spans on the walls and floor. Keep both sides of
    // every change in depth so the bevel normals and shadows are intact.
    const row = y * (W+1)
    const sameDepth = (a,b) => vertices[6*a + 2] === vertices[6*b + 2]
      && vertices[6*(a-W-1) + 2] === vertices[6*(b-W-1) + 2]
    for (let left = row; left < row + W;) {
      let right = left + 1
      if (sameDepth(left,right)) {
        while (right < row + W && sameDepth(left,right+1)) right++
      }
      indices[j++] = left - W - 1
      indices[j++] = right - W - 1
      indices[j++] = right
      indices[j++] = right
      indices[j++] = left
      indices[j++] = left - W - 1
      left = right
    }
  }
  return {vertices,indices:indices.subarray(0,j),heights,width:W+1,height:H+1}
}

export const architectureVertex = `
layout(location=0) in vec3 vertex;
layout(location=1) in vec3 attr;
out vec3 position;
out vec2 atlas;
out float sheen;
void main() {
  position = vertex;
  atlas = attr.xy;
  sheen = attr.z;
  gl_Position = vec4(atlas * 2. - 1.,0.,1.);
}`

// The room sees the fire reflected from the hearth ledge and the opposite
// room wall. Trace short rays toward that light to catch the ledge, lintel
// and corbels. Direct light inside the box uses the moving wood silhouettes.
export const bounce = `
in vec3 position;
in vec2 atlas;
in float sheen;
uniform sampler2D roomHeight;
uniform float opening;
uniform float arch;
uniform sampler2D exterior;
uniform vec4 plate;
out vec4 result;

// Interpolate a homogeneous ray so only the final division remains
// inside each shadow test. Store world depth in z and perspective divisor in w.
vec4 projectRoom(vec3 pos) {
  float w = 1.-pos.z/3.1;
  vec2 st = (plate.xy+vec2(0.,.5*plate.z))*w + plate.z*vec2(.5625,1.)*(pos.xy-vec2(0.,.5));
  return vec4(st,pos.z,w);
}

float occluder(vec4 origin,vec4 lamp,float k) {
  float u = .65*k*k + .13*k;
  vec4 q = mix(origin,lamp,u);
  float z = textureLod(roomHeight,q.xy/q.w,0.).r * 2.5 - .7;
  return smoothstep(.03,.085+u*.47,z-q.z);
}

float visibility(vec3 from, vec3 to) {
  vec4 origin = projectRoom(from), lamp = projectRoom(to);
  float obscured = 0.;
  // The fixed bounds let the GPU precompute sample distances.
  if (detail == 0) {
    for (int i=1; i<=4; i++) obscured = max(obscured,occluder(origin,lamp,float(i)/5.));
  } else if (detail == 1) {
    for (int i=1; i<=7; i++) obscured = max(obscured,occluder(origin,lamp,float(i)/8.));
  } else {
    for (int i=1; i<=10; i++) obscured = max(obscured,occluder(origin,lamp,float(i)/11.));
  }
  return 1. - .78 * obscured;
}

void main() {
  vec3 n = normalize(cross(dFdx(position),dFdy(position)));
  // The firebox has its own lighting. Leave the edge blend and the
  // widest mip footprint intact. No point farther in reads roomLight.
  vec2 q = (atlas-plate.xy)/(plate.z*vec2(.5625,1.));
  float pad = .053+24./(432.*plate.z);
  float x = abs(q.x)+pad;
  if (x < plate.w && q.y > pad && q.y+pad < opening-arch*sq(x/plate.w)) {
    result = vec4(0.);
    return;
  }
  vec3 eye = normalize(vec3(0.,.5,3.1) - position);
  vec3 mirror = reflect(-eye,n);
  vec3 p = position;
  vec3 reflected = vec3(0.);
  vec3 weighted = vec3(0.);
  float total = 0.;
  float rough = textureLod(exterior,atlas,.45).g;
  float ledge = max(n.y,0.) * smoothstep(.35,.72,p.z);
  // Three patches of the live flame field drive separate area lights.
  for (int i=0; i<3; i++) {
    vec4 flame = firelight(i);
    vec3 source = flame.xyz;
    float high = sat((flame.y - .265) * 3.6);
    float intensity = flame.w;
    vec3 d = source - p;
    float d2 = max(.01,dot(d,d));
    vec3 l = d * inversesqrt(d2);
    float direct = max(0.,dot(n,l)) * intensity / (.45 + d2);
    float spec = pow(max(0.,dot(mirror,l)),mix(18.,58.,sheen));
    reflected += vec3(direct, intensity * spec * (.35 + .75 * rough), high * intensity);
    total += intensity;
    weighted += source * intensity;
  }
  vec3 mean = weighted / max(.001,total);
  vec3 bouncePos = vec3(mean.x * 2.6,.03 + .21 * mean.y,1.24 + mean.z * .63);
  vec3 d = bouncePos - p;
  float d2 = dot(d,d);
  vec3 l = d * inversesqrt(max(.001,d2));
  float shade = visibility(p + n * .016,bouncePos);
  float irradiance = max(0.,dot(n,l)) * total * shade / (.88 + d2);
  float glint = pow(sat(dot(mirror,l)),20.) * total * shade;
  float diffuse = .54 * irradiance + .34 * reflected.x;
  float specular = (sheen * .8 + .16) * (reflected.y + .33 * glint);
  float spill = total * .04 + reflected.z * .024;
  result = vec4(sat(diffuse),sat(specular),sat(spill),ledge);
}`
