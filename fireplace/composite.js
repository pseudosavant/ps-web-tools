export const composite = `
in vec2 uv;
out vec4 result;
uniform sampler2D solids;
uniform float exposure;
uniform int look;

vec3 emission(float heat, float base) {
  // Translucent amber soot at the outer boundary, then a luminous mantle
  // and a much cooler blue root where the volatiles first meet oxygen.
  float shell = smoothstep(.018,.24,heat);
  float bright = smoothstep(.15,.55,heat);
  float yellow = smoothstep(.05,.38,heat);
  vec3 color = vec3(1.27, .25 + .56 * yellow, .052 + .44 * bright);
  color += vec3(.14,.37,.43) * smoothstep(.27,.64,heat);
  float core = smoothstep(.38,.71,heat);
  color *= 1. - .51 * core;
  float blue = smoothstep(.31,.63,heat) * base;
  return mix(color, vec3(.054,.204,.45), blue) * shell * (.48 + .63 * bright);
}

void main() {
  vec2 p = view(uv);
  vec2 q = toUV(p);
  vec4 plume = texture(field,q);
  vec4 spill = textureLod(field,q,4.2);
  vec3 broad = textureLod(field,q,6.).rgb;
  vec2 shimmer = vec2(0.);
  vec4 turbulenceMap = noise4(p * vec2(3.45,2.2) - vec2(0.,t*1.56));
  if (detail > 0) {
    float haze = sat(spill.a * 1.5 + dot(spill.rgb,vec3(.62))) * smoothstep(.22,.6,p.y);
    shimmer = (turbulenceMap.zw - .5) * vec2(.0025,.0036) * haze;
    vec2 ripple = (turbulenceMap.xy - .5) * .017;
    ripple += (turbulenceMap.zw - .5) * .003;
    if (detail > 1) ripple += (noise4(p*8. - vec2(-.14,t*4.)).xy - .5) * .003;
    plume = texture(field,q + ripple);
  }
  vec4 surface = texture(solids, uv + shimmer);
  vec3 visible = 1. - step(vec3(.17, .5, .83), vec3(surface.a));
  vec3 energy = max(vec3(0.),plume.rgb - .027) * visible;
  vec3 fold = textureLod(field,q + (turbulenceMap.xy-.5)*.023 + vec2(.006,-.012),1.65).rgb;
  vec3 lead = clamp((plume.rgb - fold)*.31,vec3(-.075),vec3(.075));
  energy = max(vec3(0.), energy * (.87 + .22 * turbulenceMap.x) + lead * visible);
  vec3 bloom = max(vec3(0.),mix(spill.rgb, broad, .64) - .026);
  float halo = dot(bloom, vec3(.74,.63,.56)) * (1. - .66 * surface.a);
  float base = (1. - smoothstep(.15,.37,p.y)) * (.85 + .24 * air);
  vec3 fire = emission(energy.r,base) + emission(energy.g,base) + emission(energy.b,max(base,.44));
  float soot = smoothstep(.045,.39,plume.a) * smoothstep(.24,.82,p.y);
  vec3 color = surface.rgb + fire + vec3(.86,.26,.056) * halo;
  color += vec3(.15,.109,.081) * soot * visible.x;
  if (look == 1) {
    color = pow(max(color, vec3(0.)), vec3(1.08)) * vec3(1.07,.92,.8);
    color += vec3(.013,.022,.031) * (1. - smoothstep(.04,.47,color.r));
  } else if (look == 2) {
    color *= vec3(1.1,1.04,1.23);
    color += vec3(.04,.13,.42) * smoothstep(.26,.58,energy.b);
  } else if (look == 3) {
    float key = floor(sat(dot(color, vec3(.32,.54,.14))) * 8.) * .125;
    color = mix(vec3(.062,.024,.056), vec3(.87,.18,.062), smoothstep(.0,.5,key));
    color = mix(color,vec3(1.,.87,.58), smoothstep(.47,.97,key));
  }
  // A soft shoulder keeps the core of a bright flame from clipping hard.
  vec3 over = max(vec3(0.),color - .73);
  color = min(color,vec3(.73)) + over / (1. + over * 3.7);
  result = vec4(color * exposure, 1.);
}`

export const sparksVertex = `
layout(location=0) in vec4 ember;
layout(location=1) in vec2 velocity;
out vec3 trail;
uniform float pixels;
void main() {
  vec2 clip = (ember.xy - lens.zw) / lens.xy * 2. - 1.;
  gl_Position = vec4(clip,0.,1.);
  gl_PointSize = max(1., pixels / lens.y * ember.z);
  trail = vec3(velocity, ember.w);
}`

export const sparks = `
in vec3 trail;
out vec4 result;
void main() {
  vec2 p = gl_PointCoord - .5;
  float d = length(vec2((p.x + p.y * trail.x) * trail.y, p.y));
  float a = 1. - smoothstep(.0,.49,d);
  result = vec4(vec3(1., .32 + .5 * a, .074 + .22 * a) * trail.z * a, 1.);
}`
