// Integrate energy and its first moments across the three flame layers.
// A rising tongue shifts its light vertically and sideways. Local flares
// move the shadow penumbra even when the overall fuel load is constant.
export const measure = `
out vec4 result;
uniform highp sampler3D gases;
void main() {
  int zone = int(gl_FragCoord.x);
  float center = (float(zone)-1.) * .30;
  float lod = log2(float(textureSize(field,0).y) * .068);
  float total = 0.;
  vec3 moment = vec3(0.);
  for (int y=0; y<8; y++) {
    float h = .185 + .087 * float(y);
    for (int x=-2; x<=2; x++) {
      float dx = .078 * float(x);
      vec2 q = toUV(vec2(center+dx,h));
      vec3 v = textureLod(field,q,lod).rgb;
      if (detail > 0) {
        vec3 peak = vec3(0.);
        for (int layer=0; layer<3; layer++) {
          for (int k=0; k<5; k++) {
            float z = (float(5*layer + k)+.5)/15.;
            vec4 cell = textureLod(gases,vec3(q,z),0.);
            peak[layer] = max(peak[layer],dot(cell.rb,vec2(.72,.28)));
          }
        }
        v = .38*v + .62*peak;
      }
      v = smoothstep(vec3(.008), vec3(.47), v);
      // Integrate the layer depths with a tent at the region boundaries.
      float edge = abs(x)==2 ? .47 : 1.;
      float e = dot(v,vec3(.92,1.,1.06));
      float mass = min(1.5,e)*edge;
      float z = dot(v,vec3(-.15,.052,.256)) / max(.001,e);
      total += mass;
      moment += vec3(dx,h,z) * mass;
    }
  }
  // The ember bed supplies steady warm fill as the last flames die out.
  float steady = max(0.,light[zone]) * .34;
  float gas = 1.17 * (1. - exp(-total * .051));
  float flux = steady + gas;
  vec3 location = vec3(0.,.255,.04) * steady;
  location += moment * gas / max(.001,total);
  location /= max(.001,flux);
  result = vec4(.5+location.x/.38,(location.y-.12)/.76,.5+location.z/.56,flux/1.5);
}`

// Soft occlusion of three extended light sources by the moving billets.
// Evaluate in hearth space on a small grid. The masonry stays tack sharp.
export const illumination = `
in vec2 uv;
out vec4 result;
uniform vec4 logs[14];

float visibility(vec3 from, vec3 to) {
  vec3 ray = to - from;
  float length2 = dot(ray,ray);
  float shadow = 0.;
  for (int i = 0; i < 14; i+=2) {
    float radius = logs[i].w;
    if (radius <= .001) continue;
    vec3 edge = logs[i+1].xyz - logs[i].xyz;
    vec3 offset = logs[i].xyz - from;
    // Closest points on a light ray and a finite wood axis.
    float proj = dot(ray,edge);
    float parallel = dot(ray,offset);
    float determinant = max(.0001,length2 * dot(edge,edge) - proj * proj);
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
  float lux = 0.;
  for (int i=0; i<3; i++) {
    vec4 flame = firelight(i);
    lux += bounce(hit,normal,flame.xyz,flame.w);
  }
  result = vec4(lux * .21,0.,0.,1.);
}`
