// The opaque pass writes lit surface color plus a flame occlusion index.
// Sampling the live temperature map lights the walls and billet edges without
// baking the brightness of any scene into the fire itself.
export const room = `
in vec2 uv;
out vec4 result;
uniform sampler2D surround;
uniform sampler2D clinker;
void main() {
  vec2 p = view(uv);
  vec2 st = vec2(p.x * .5625 + .5, p.y);
  vec3 base = texture(surround, st).rgb;
  vec3 hot = textureLod(field, toUV(p), 5.).rgb;
  float plume = dot(hot, vec3(.86,.6,.43));
  float lamp = mix(light.x, light.z, st.x) + light.y * .28;
  float nearFire = 1. / (1. + 3.9 * sq(p.x) + 10. * sq(p.y - .37));
  float bounce = lamp * (.27 + nearFire * 1.08) + plume;
  vec3 color = base * (vec3(.061,.059,.07) + bounce * vec3(1.27,.84,.53));
  color *= 1. - .36 * smoothstep(.56, .9, length(p - vec2(0.,.42)));
  // A pile of hot fragments, with a varying silhouette and independent
  // variations in heat. The silver ash stays neutral as the bed cools.
  vec2 bed = vec2(p.x / 1.38 + .5, (p.y - .004) * 3.98);
  vec3 coal = texture(clinker, bed).rgb;
  vec4 rough = noise4(p * 1.7);
  float edge = length((bed - vec2(.5,.45)) * vec2(2.05,1.95));
  edge += .135 * (rough.z - .5) + .14 * (rough.x - .5) - coal.r * .095;
  float mask = 1. - smoothstep(.8,1.03,edge);
  float pulse = noise4(1.23 * p + vec2(.032, -.041) * t).y - .5;
  float heat = coals * (.68 + .42 * pulse + .62 * nearFire + .31 * (rough.y - .5));
  float carbon = dot(coal, vec3(.18,.48,.34));
  vec3 cold = vec3(.42,.38,.37) * carbon * (.18 + lamp);
  vec3 ember = coal * vec3(1.26,1.04,.79) * heat;
  ember += vec3(.28,.11,.016) * smoothstep(.52, 1.03, coal.r) * heat * heat;
  float mound = smoothstep(.6,1.,edge);
  float shade = smoothstep(.0,.145,p.y) * .31 + .68 - .64 * mound;
  color = mix(color * (1. - .43 * mask), max(cold, ember) * shade, mask);
  result = vec4(color,0.);
}`

export const solidVertex = `
layout(location=0) in vec3 pos;
layout(location=1) in vec3 tex;
uniform vec4 head;
uniform vec4 tail;
uniform vec4 wood;
uniform sampler2D charcoal;
out vec3 world;
out vec3 st;
out vec3 radial;
void main() {
  if (tail.w > 2.5) {
    world = pos;
    st = pos;
    radial = vec3(0.);
  } else {
    vec3 axis = normalize(tail.xyz - head.xyz);
    vec3 toward = normalize(cross(axis, vec3(0.,1.,0.)));
    vec3 up = cross(toward, axis);
    float roll = (wood.w - .5) * .82 + .23 * wood.z;
    vec2 v = mat2(cos(roll),sin(roll),-sin(roll),cos(roll)) * pos.yz;
    vec3 delta = v.x * up + v.y * toward;
    radial = abs(tex.z) > .5 ? axis * tex.z : delta;
    st = tex;
    st.xy = tex.xy * vec2(.82,.93) + vec2(wood.w * .17, .04);
    float relief = textureLod(charcoal, st.xy, 2.).g - .39;
    world = mix(head.xyz, tail.xyz, pos.x) + delta * head.w * (1. + .11 * relief * wood.x);
  }
  float w = 1. - world.z / 3.1;
  vec2 p = (world.xy - vec2(0.,.5)) + vec2(0.,.5) * w;
  vec2 clip = 2. * (p - lens.zw * w) / lens.xy - w;
  gl_Position = vec4(clip, -world.z, w);
}`

export const solid = `
in vec3 world;
in vec3 st;
in vec3 radial;
out vec4 result;
uniform vec4 head;
uniform vec4 tail;
uniform vec4 wood; // char, temperature, settling, seed
uniform sampler2D charcoal;
uniform sampler2D timber;

void main() {
  vec3 n = normalize(cross(dFdx(world), dFdy(world)));
  if (n.z < 0.) n = -n;
  vec2 p = (world.xy - vec2(0.,.5)) / (1. - world.z / 3.1) + vec2(0.,.5);
  vec3 plume = textureLod(field, toUV(p), 4.).rgb;
  float lit = dot(plume, vec3(.92,.82,.66));
  float lamp = mix(light.x,light.z,p.x + .5);
  vec3 fireColor = vec3(1.,.49,.19);
  if (tail.w > 2.5) {
    float grit = noise4(p * 14.).z;
    vec3 dir = normalize(vec3(-world.x, .42 - world.y, -.33));
    float edge = pow(1. - abs(n.z), 3.);
    float forge = .045 + .44 * max(0., dot(n,dir)) + .23 * edge + .08 * max(0.,-n.y);
    vec3 iron = (.72 + grit * .56) * (vec3(.024,.02,.019) + forge * (lit + lamp) * fireColor);
    result = vec4(iron,1.);
    return;
  }
  vec3 rough = texture(charcoal, st.xy).rgb;
  vec3 raw = texture(timber, st.xy).rgb;
  vec4 fleck = noise4(st.xy * vec2(2.1,1.32));
  vec4 grain = noise4(st.xy * vec2(.61,.43) + wood.w);
  float ridges = rough.g;
  if (abs(st.z) > .5) {
    vec2 local = st.xy - vec2(.41 + .17 * wood.w,.505);
    float rings = sin((length(local) + .025 * fleck.x + .008 * fleck.z) * 234.);
    raw = mix(raw, vec3(.58,.39,.22), .54) * (.93 + .14 * rings);
    ridges *= .84 + .12 * rings;
  }
  vec3 normal = normalize(mix(normalize(radial), n, .29));
  float lower = sat(.5 - .59 * normal.y);
  float rim = pow(1. - abs(normal.z), 2.);
  float checking = 1. - smoothstep(.025, .19, ridges + .125 * (fleck.z - .46));
  float age = wood.x * 1.09 + .27 * (grain.x-.5) + .16 * (fleck.g-.5) + .17 * lower;
  float charred = smoothstep(.31,.71,age);
  float flake = smoothstep(.46, .82, ridges) * (.35 + .65 * grain.b);
  float incidence = max(0., dot(normal, normalize(vec3(-world.x,.52-world.y,-world.z))));
  float uplight = lower * lower * coals * 1.2;
  vec3 albedo = mix(raw * .8, vec3(.021 + .39 * ridges * ridges + .27 * flake), charred);
  float irradiance = lamp * (.38 + incidence * .95) + uplight + .75 * lit + rim * 1.12 * lamp;
  vec3 color = albedo * (vec3(.09,.085,.09) + irradiance * vec3(1.,.53,.26));
  // Fissures are hottest at the edges and underside of a log. The charcoal
  // covering it remains opaque except where the shell has actually split.
  float hot = .25 * grain.y + .33 * fleck.y + .62 * lower + .2 * rim + .29 * lit;
  hot += .12 * (noise4(st.xy * .8 + vec2(t*.035, wood.w)).z - .5);
  float temp = wood.y * charred * (.62 + .32 * coals);
  float glow = smoothstep(.32, 1.12, hot) * temp;
  float cracks = checking * glow * (.37 + .74 * grain.z + .32 * fleck.x);
  color += vec3(1.52,.48,.062) * cracks * vec3(1.,cracks,cracks*cracks);
  color += vec3(1.,.22,.036) * glow * glow * (.075 + .83 * flake + .55 * rim);
  result = vec4(color, tail.w / 3.);
}`
