// The wind grid is thinner along the line of sight. Stack its XY slices
// in an atlas to run each 3D pressure sweep in one draw. The first three
// channels hold velocity relative to the chimney draft. The fourth holds
// pressure during projection and curl magnitude between time steps.
export const grids = [[48,30,8],[64,40,12],[96,60,20]]

// Quality uses six Chebyshev-weighted Jacobi sweeps. The normalized
// seven-point operator has spectrum [0,2]. Reciprocal Chebyshev nodes
// on [.452,2] keep the long-wave response of eight .79 sweeps while
// damping short waves. Alternate larger and smaller weights to keep
// intermediate pressures bounded, especially on fixed-point buffers.
export const pressureWeights = [
  [.79,.79],
  [.79,.79,.79,.79],
  [.563920,1.473406,.701102,2.090417,.974969,.506681]
]

export const windGrid = `
uniform highp sampler2D flowField;
uniform vec3 cells;
const float neutral = 128./255.;

// XYZ holds local motion. W holds the magnitude of the last curl.
vec4 windAt(vec3 q) {
  vec2 edge = .5/cells.xy;
  vec2 xy = clamp(q.xy,edge,1.-edge);
  float z = clamp(cells.z*q.z-.5,0.,cells.z-1.);
  vec2 uv0 = vec2(xy.x,(xy.y+floor(z))/cells.z);
  vec2 uv1 = uv0 + vec2(0.,1./cells.z);
  vec4 one = textureLod(flowField,uv0,0.);
  vec4 two = textureLod(flowField,uv1,0.);
  return 2.*(mix(one,two,fract(z))-neutral);
}`

const common = windGrid + `
in vec2 uv;
out vec4 result;

ivec2 address(ivec3 point) {
  ivec3 q = clamp(point,ivec3(0),ivec3(cells)-1);
  return ivec2(q.x,q.y+int(cells.y)*q.z);
}

ivec3 volumeCell() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  // A fragment center sits half a cell away from either slice edge.
  // One floating-point quotient gives the slice and its local row.
  int z = int(gl_FragCoord.y/cells.y);
  return ivec3(p.x,p.y-z*int(cells.y),z);
}

vec4 sampleCell(ivec3 point) {
  return texelFetch(flowField,address(point),0) - neutral;
}

vec3 curl(vec3 dx,vec3 dy,vec3 dz) {
  return vec3(dy.z-dz.y,dz.x-dx.z,dx.y-dy.x);
}

const ivec3 X = ivec3(1,0,0);
const ivec3 Y = ivec3(0,1,0);
const ivec3 Z = ivec3(0,0,1);
`

export const accelerate = common + `
uniform float dt;
uniform highp sampler3D gases;
uniform vec4 logs[28];

// Heat release is concentrated where freshly released wood gas has
// mixed with the updraft. Reduce the source in very rich pockets.
float expansion(vec4 v) {
  float mixed = smoothstep(.012,.135,v.g)*(1.-smoothstep(.15,.39,v.g));
  return mixed*smoothstep(.075,.48,v.r);
}

// Use the same four heat samples on each level for both the bend
// of a rising pocket and the upward acceleration at its center.
vec4 heatRing(vec3 p,vec3 right,vec3 front) {
  return vec4(textureLod(gases,p+right,0.).r,textureLod(gases,p-right,0.).r,
              textureLod(gases,p+front,0.).r,textureLod(gases,p-front,0.).r);
}

void main() {
  ivec3 cell = volumeCell();
  vec3 q = (vec3(cell)+.5)/cells;
  vec3 p = (q-.5)*vec3(1.6,1.,1.);
  p.y = gasHeight(q.y)-.5;
  vec3 draft = vec3(-.22*p.x,(.51+.27*air)*draftScale(),-.21*p.z);
  vec3 v = sampleCell(cell).rgb*2.;
  vec3 origin = q-(v+draft)*vec3(.625,1.,1.)*dt;
  origin.y = gasRow(p.y+.5-(v.y+draft.y)*dt);
  v = windAt(origin).xyz;

  // Heating the rear face and heating the near face create different
  // plumes. A small amount of the fine tracer survives on narrow jets.
  vec4 gas = textureLod(gases,q,0.);
  vec3 sheet = textureLod(field,q.xy,3.).rgb;
  float local = dot(sheet,max(vec3(0.),1.-3.4*abs(vec3(.27,.52,.78)-q.z)));
  float hot = smoothstep(.013,.58,gas.r+.28*gas.b+.39*local);
  vec3 force = vec3(-.41*p.x,3.96,-.48*p.z)*hot - vec3(0.,.44,0.);

  // A rising packet pulls in air below its widest point and pushes
  // outward at its head. Use a discrete double curl of the heat field
  // to add a local roll without pushing the whole column sideways.
  if (detail > 0 && (gas.r > .008 || local > .017)) {
    vec3 L = vec3(.042,0.,0.), H = vec3(0.,.047,0.), D = vec3(0.,0.,.085);
    vec3 up = q+H, down = q-H;
    vec4 above = heatRing(up,L,D);
    vec4 below = heatRing(down,L,D);
    vec4 swing = above-below;
    vec4 around = .5*(above+below);
    float core = textureLod(gases,up,0.).r+textureLod(gases,down,0.).r;
    vec2 plume = core - around.xz - around.yw;
    vec2 bend = swing.xz - swing.yw;
    vec3 roll = vec3(1.07*bend.x,2.43*plume.x+1.38*plume.y,.805*bend.y);
    // Stronger rolls above the grate stretch and pinch off tips.
    vec3 lift = vec3(3.36,1.67,3.36);
    force += roll * mix(vec3(1.),lift,smoothstep(.37,.69,q.y));
  }

  // Vorticity confinement returns some of the small rolls lost to
  // interpolation. Scale Z differences for the longer cells in depth.
  float ratio = cells.z/cells.y;
  vec4 dx = sampleCell(cell+X)-sampleCell(cell-X);
  vec4 dy = sampleCell(cell+Y)-sampleCell(cell-Y);
  vec4 dz = (sampleCell(cell+Z)-sampleCell(cell-Z))*ratio;
  vec3 omega = curl(dx.xyz,dy.xyz,dz.xyz);
  vec3 slope = vec3(dx.a,dy.a,dz.a);
  force += 5.6*cross(slope*inversesqrt(.00014+dot(slope,slope)),omega);

  if (q.y < .84 && abs(p.x)<.73) {
    vec3 world = p*vec3(vec2(1.-p.z/3.1),1.) + vec3(0.,.5,0.);
    for (int i=0;i<28;i+=2) {
      vec4 head = logs[i];
      if (head.w == 0.) break;
      if (head.w < .004) continue;
      vec3 axis = logs[i+1].xyz;
      vec3 r = world-head.xyz;
      vec3 d = r - axis*sat(dot(r,axis)/logs[i+1].w);
      float wake = 1.-smoothstep(.48,2.56,dot(d,d)/sq(head.w));
      force += wake*(2.22*d/head.w - vec3(0.,1.85,0.));
    }
  }
  v = (v+dt*force)*exp(-dt*3.6);
  v *= smoothstep(.02,.13,q.y)*(1.-smoothstep(.63,.8,abs(p.x)));
  v.z *= 1.-smoothstep(.34,.5,abs(p.z));
  // Seed the pressure solve with a small expansion near the reacting
  // gas at the back of the grate, where the draft is confined.
  float pulse = .27*expansion(gas)*(1.-smoothstep(.23,.6,q.z));
  result = neutral + vec4(clamp(.5*v,vec3(-.49),vec3(.49)),pulse);
}`

export const project = common + `
uniform float relaxation;
void main() {
  ivec3 i = volumeCell();
  vec4 c = sampleCell(i);
  vec4 east = sampleCell(i+X), west = sampleCell(i-X);
  vec4 north = sampleCell(i+Y), south = sampleCell(i-Y);
  vec4 front = sampleCell(i+Z), rear = sampleCell(i-Z);
  float ratio = cells.z/cells.y;
  if (relaxation == 0.) {
    // A forward gradient and backward divergence form the same seven
    // point Laplacian used for pressure, without checkerboard modes.
    c.rgb -= vec3(east.a-c.a,north.a-c.a,ratio*(front.a-c.a))*.5;
    vec3 omega = curl(east.rgb-west.rgb,north.rgb-south.rgb,ratio*(front.rgb-rear.rgb));
    c.a = min(.49,length(omega)*.8);
  } else {
    float divergence = (c.x-west.x)+(c.y-south.y)+ratio*(c.z-rear.z);
    float sum = east.a+west.a+north.a+south.a+sq(ratio)*(front.a+rear.a);
    float target = (sum-2.*divergence)/(4.+2.*sq(ratio));
    c.a = mix(c.a,target,relaxation);
  }
  result = neutral+c;
}`
