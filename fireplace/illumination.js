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
    float x = .292 * (float(i) - 1.);
    vec3 high = textureLod(field,toUV(vec2(x,.56)),6.25).rgb;
    vec3 low = textureLod(field,toUV(vec2(x,.325)),6.25).rgb;
    float upper = sat(dot(high,vec3(1.45,1.2,.63)));
    float lower = sat(dot(low,vec3(.91,.82,.71)));
    vec3 pos = vec3(x,.265 + .195 * upper + .088 * air,.025);
    float strength = light[i] * .37 + .44 * upper + .31 * lower;
    lux += bounce(hit,normal,pos,strength);
  }
  result = vec4(lux * .21,0.,0.,1.);
}`
