// Measure many columns in parallel, reusing the glare buffer before
// the camera pass. Each of the three lights covers 8 by 16 columns.
// The weighted positions survive 2 by 2 filtering in the reduction.
export const lightField = `
out vec4 result;
uniform highp sampler3D gases;
void main() {
  int zone = int(gl_FragCoord.x)/8;
  float center = (float(zone)-1.)*.30;
  float dx = (mod(gl_FragCoord.x,8.)-4.)*.047;
  float h = .119 + .048*gl_FragCoord.y;
  vec2 q = toUV(vec2(center+dx,h));
  float energy = 0.;
  float depth = 0.;
  for (int k=0; k<15; k++) {
    float z = (float(k)+.5)/15.;
    vec4 cell = textureLod(gases,vec3(q,z),0.);
    // Hot soot radiates. Cold, unburned vapour contributes very little.
    float hot = max(0.,cell.r+.23*cell.b-.45*cell.g);
    float carbon = max(0.,cell.b-.02);
    float emission = carbon * (.08 + sq(hot));
    energy += emission;
    depth += emission*z;
  }
  float edge = 1.-smoothstep(.115,.19,abs(dx));
  float mass = energy/(.52+energy)*edge;
  float z = depth/max(.001,energy)-.5;
  vec2 pos = vec2(center+dx,h-.5)*(1.-z/3.1);
  result = vec4(.5+(pos.x-center)/.48,.5+pos.y,.5+z,1.)*mass;
}`

export const measure = `
out vec4 result;
uniform sampler2D scatter;
void main() {
  int zone = int(gl_FragCoord.x);
  vec4 sum = vec4(0.);
  for (int y=0; y<8; y++) {
    for (int x=0; x<4; x++) {
      vec2 q = vec2(zone*8+2*x+1,2*y+1)/vec2(textureSize(scatter,0));
      sum += textureLod(scatter,q,0.);
    }
  }
  vec3 mean = sum.rgb/max(.001,sum.a);
  vec3 moment = vec3((mean.x-.5)*.48,mean.y,mean.z-.5);
  float total = sum.a*3.4;
  // The ember bed supplies steady warm fill as the last flames die out.
  float steady = .202*power + .101*coals;
  float gas = 1.27 * (1. - exp(-total * .051));
  float flux = steady + gas;
  vec3 location = vec3(0.,.255,.04) * steady;
  location += moment * gas;
  location /= max(.001,flux);
  result = vec4(.5+location.x/.38,(location.y-.12)/.76,.5+location.z/.56,flux/1.5);
}`

// Soft occlusion of three extended light sources by the moving billets.
// Evaluate in hearth space on a small grid. The masonry stays tack sharp.
export const illumination = `
in vec2 uv;
out vec4 result;
uniform vec4 logs[28];

float visibility(vec3 from, vec3 to) {
  vec3 ray = to - from;
  float length2 = dot(ray,ray);
  float shadow = 0.;
  for (int i = 0; i < 28; i+=2) {
    float radius = logs[i].w;
    if (radius == 0.) break;
    vec3 edge = logs[i+1].xyz;
    vec3 offset = logs[i].xyz - from;
    // Closest points on a light ray and a finite wood axis.
    float proj = dot(ray,edge);
    float parallel = dot(ray,offset);
    float determinant = max(.0001,length2 * logs[i+1].w - proj * proj);
    float u = sat((proj * parallel - length2 * dot(edge,offset)) / determinant);
    float d = (u * proj + parallel) / length2;
    vec3 delta = offset + u * edge - sat(d) * ray;
    float penumbra = .018 + .123 * (1. - sat(d));
    float blocked = (1. - smoothstep(radius * .54, radius + penumbra, length(delta)));
    shadow += blocked * smoothstep(-.1,.27,d) * (1. - smoothstep(.9,1.1,d));
  }
  return 1. / (1. + shadow * 1.76);
}

float bounce(vec3 point,vec3 normal,vec3 emitter,float lamp) {
  vec3 delta = emitter - point;
  float d2 = dot(delta,delta);
  float cosine = max(.0,dot(normal,delta)*inversesqrt(max(.001,d2)));
  return lamp * cosine * visibility(emitter,point) / (.28 + d2);
}

void main() {
  vec2 p = vec2((uv.x - .5) * 1.777778,uv.y);
  vec2 sight = p - vec2(0.,.5);
  float side = .796 / max(.001,abs(sight.x));
  float floorPlane = .425 / max(.001,-sight.y);
  float back = 1.21;
  float w = min(back,min(floorPlane,side));
  vec3 hit = vec3(sight * w + vec2(.0,.5),3.1*(1. - w));
  vec3 normal = w == back ? vec3(0.,0.,1.) : w == floorPlane ? vec3(0.,1.,0.) : vec3(-sign(sight.x),0.,0.);
  // Use the spare channels of the wall lighting map to estimate the
  // light reaching smoke along a ray at the same three depths as the fire.
  vec3 z = vec3(-1.,0.,1.)/3.;
  vec3 eye = normalize(vec3(-sight,3.1));
  vec3 incident = vec3(0.);
  float lux = 0.;
  for (int i=0; i<3; i++) {
    vec4 flame = firelight(i);
    // Only indoor walls read red. The clearing has a shadow cube, so
    // skip its three log visibility walks but keep the smoke channels.
    if (!openSky) lux += bounce(hit,normal,flame.xyz,flame.w);

    // Backlit wisps scatter more light toward the eye. Soften the
    // direction and falloff for the finite extent of each flame.
    vec3 dz = z - flame.z;
    vec3 dx = p.x - flame.x - z*(p.x/3.1);
    vec3 dy = p.y - flame.y - z*((p.y-.5)/3.1);
    vec3 d2 = dx*dx + dy*dy + dz*dz;
    vec3 cosine = (eye.x*dx+eye.y*dy+eye.z*dz)*inversesqrt(.021+d2);
    vec3 spread = 1.-.59*cosine;
    incident += flame.w * .652 / (spread*spread*(.13+d2));
  }
  result = vec4(lux * .21,incident/(6.+incident));
}`
