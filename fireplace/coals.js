import { bedHeight } from './geometry.js'

// Use the same top-down coordinates as the ash material. The coals
// store slow changes in temperature and dust, plus a short-lived flash
// of freshly exposed carbon after an impact.
const width = 32, height = 24
const size = width*height
const clamp = x => Math.max(0,Math.min(1,x))
const follow = (dt,duration) => -Math.expm1(-dt/duration)
const centerX = x => ((x+.5)/width-.5)*1.29
const centerZ = z => .55-(z+.5)/height

// Each patch sees a different part of the moving column. Look up
// and inward so flame behind the rail can also light the front row.
export const coalLight = `
in vec2 uv;
out vec4 result;
uniform sampler2D emberBed;
uniform sampler2D emberBase;
uniform sampler2D projectedWind;
uniform sampler2D freshGas;
uniform highp sampler3D gases;
uniform float dt;
uniform float rounding;
uniform bool resetBed;
uniform bool blocks;

float radiation(vec3 p) {
  vec2 projected = (p.xy-vec2(0.,.5))/(1.-p.z/3.1) + vec2(0.,.5);
  vec4 gas = textureLod(gases,vec3(toUV(projected),p.z+.5),0.);
  float hot = max(0.,gas.r+.23*gas.b-.45*gas.g);
  return hot*(.21+1.94*gas.b);
}

void main() {
  vec2 pos = vec2((uv.x-.5)*1.29,.55-uv.y);
  float x = pos.x, z = pos.y;
  float low = radiation(vec3(x,.215,z*.86));
  float above = radiation(vec3(x*.95,.297,z*.71));
  float side = radiation(vec3(.87*x-.054,.39,z*.61))
             + radiation(vec3(.87*x+.054,.39,z*.61));
  float high = radiation(vec3(.79*x,.475,z*.47));
  float light = .49*low+.48*above+.22*side+.29*high;
  float flame = 1.-exp(-1.49*light);
  vec4 base = blocks ? vec4(.57,.4,0.,.5) : textureLod(emberBase,uv,0.);
  if (!blocks && power < .36) {
    // Charcoal still glows after the flames die. Sample the draft
    // just above each patch and fade out as the last carbon cools.
    vec2 q = toUV(vec2(x,-.31)/(1.-z/3.1)+vec2(0.,.5));
    vec2 wind = textureLod(projectedWind,q,0.).yw;
    // The front layer stores its vertical velocity alongside the fuel.
    float front = textureLod(freshGas,q,0.).a;
    float layer = 1.+3.*z;
    float draft = mix(mix(wind.x,wind.y,sat(layer)),front,sat(layer-1.));
    float flow = smoothstep(-.176,.20,2.*(draft-128./255.));
    float live = smoothstep(.126,.324,base.r)*(1.-.405*base.g)*smoothstep(.028,.227,coals);
    float exposed = live*(.26+.633*flow)*(.6+.65*air);
    flame = max(flame,exposed*(1.-smoothstep(.02,.36,power)));
  }
  vec4 last = textureLod(emberBed,uv,0.);
  // The carbon core warms faster than it cools. The exposed face
  // responds to a passing tongue on a shorter time scale.
  float target = sat(.59*base.r+.73*flame+.22*base.b);
  float rate = target>last.r ? 1.88 : .57;
  float core = mix(last.r,target,1.-exp(-dt*rate));
  float face = mix(last.a,flame,1.-exp(-dt*4.3));
  if (resetBed) {
    core = target;
    face = flame;
  }
  // Round small changes over time, so a dim patch still cools at 120 Hz.
  float offset = fract(dot(gl_FragCoord.xy,vec2(.75487767,.5698403))+rounding);
  // Keep ash and impact heat from the slower bed model in G and B.
  result = floor(255.*vec4(core,base.g,base.b,face)+offset)/255.;
}`

export class CoalBed {
  constructor() {
    this.width = width
    this.height = height
    this.data = new Uint8Array(size*4)
    this.heat = new Float32Array(size)
    this.loss = new Float32Array(size)
    this.ash = new Float32Array(size)
    this.flash = new Float32Array(size)
    this.flux = new Float32Array(size)
    this.surface = new Float32Array(size)
    this.ready = false
    for (let z=0; z<height; z++) for (let x=0; x<width; x++) {
      this.surface[z*width+x] = bedHeight(centerX(x),centerZ(z))
    }
  }

  // Project the contact point down onto the bed. A fracture drops
  // embers from the new faces. A landing log sends up a wider puff.
  scatter(axis,along,strength) {
    const cx = axis[0]+along*(axis[4]-axis[0])
    const cz = axis[2]+along*(axis[6]-axis[2])
    const radius = .072+.154*strength
    let first = -1, second = -1, most = .07, next = .07
    for (let z=0; z<height; z++) {
      const dz = centerZ(z)-cz
      if (Math.abs(dz)>radius) continue
      for (let x=0; x<width; x++) {
        const dx = centerX(x)-cx
        const w = 1-(dx*dx+dz*dz)/(radius*radius)
        if (w <= 0) continue
        const k = z*width+x
        this.flash[k] = Math.max(this.flash[k],strength*w*w)
        const removed = this.ash[k]*strength*w
        this.ash[k] -= removed
        // Keep the two largest releases on the mound. Skip bare stone
        // and traces of dust left by a previous impact.
        if (removed <= next || this.surface[k] <= .082) continue
        if (removed > most) {
          second = first
          next = most
          first = k
          most = removed
        } else {
          second = k
          next = removed
        }
      }
    }
    return [first,second].filter(k=>k>=0).map(k=>({
      x:centerX(k%width), y:this.surface[k]+.005, z:centerZ(Math.floor(k/width))
    }))
  }

  // A glowing fleck only disturbs the four nearest patches. The
  // brief flash cools in real time while the uncovered core holds heat.
  deposit(x,z,strength) {
    if (!this.ready || (x/.609)**2 + ((z-.028)/.405)**2 >= 1) return
    const energy = clamp(strength)
    const u = width*(.5+x/1.29)-.5, v = height*(.55-z)-.5
    const col = Math.floor(u), row = Math.floor(v)
    for (let j=row; j<=row+1; j++) for (let i=col; i<=col+1; i++) {
      const k = j*width+i
      const share = (1-Math.abs(i-u))*(1-Math.abs(j-v))
      const impact = energy*Math.sqrt(share)
      this.flash[k] = Math.max(this.flash[k],.53*impact)
      this.ash[k] *= 1-.29*impact
      this.heat[k] += .092*impact*(1-this.heat[k])
    }
  }

  // Accumulate radiant heat at the mound from each resting section.
  // Reuse the wood solver's axes and only visit cells within reach.
  expose(source) {
    const {axis,heat,bx,by,bz,square} = source
    const radius = axis[3]
    const reach = .32+radius
    if (Math.min(axis[1],axis[5]) > .15+reach) return
    const lo = Math.max(0,Math.floor(width*(.5+(Math.min(axis[0],axis[4])-reach)/1.29)))
    const hi = Math.min(width,Math.ceil(width*(.5+(Math.max(axis[0],axis[4])+reach)/1.29)))
    const near = Math.max(axis[2],axis[6])+reach
    const far = Math.min(axis[2],axis[6])-reach
    const inv = 1/(reach*reach), power = heat*radius*radius
    const reciprocal = 1/square
    for (let z=0; z<height; z++) {
      const pz = centerZ(z)
      if (pz < far || pz > near) continue
      const dz = pz-axis[2]
      for (let x=lo,k=z*width+x; x<hi; x++,k++) {
        const dx = centerX(x)-axis[0], dy = this.surface[k]-axis[1]
        const u = clamp((dx*bx + dy*by + dz*bz)*reciprocal)
        const r2 = (dx-u*bx)**2 + (dy-u*by)**2 + (dz-u*bz)**2
        this.flux[k] += power*Math.max(0,1-r2*inv)/(.007+r2)
      }
    }
  }

  update(burn,fire,dt) {
    const {flux,heat,ash,flash,data} = this
    flux.fill(0)
    for (let n=0; n<burn.sourceCount; n++) this.expose(burn.sources[n])
    const warm = follow(burn.burnStep,8)
    const cool = follow(burn.burnStep,29)
    const settle = follow(burn.burnStep,68)
    const erosion = follow(burn.burnStep,165)*fire.coals
    const clear = follow(dt,.8)*fire.boost
    const fade = Math.exp(-dt*1.57)
    for (let k=0; k<size; k++) {
      const exposed = flux[k]/(.25+flux[k])
      const target = clamp(.13+.15*fire.fire+.82*exposed+.24*fire.boost)
      const dust = clamp(.19+.58*(1-target)+.09*fire.coals)
      if (!this.ready) {
        this.loss[k] = 0
        heat[k] = target
        ash[k] = dust
        flash[k] = 0
      } else {
        heat[k] += (target-heat[k])*(target>heat[k] ? warm : cool)
        // Slow consumption follows the core. The fast glow of
        // a passing flame never moves the surface.
        const burnRate = clamp(1.64*(heat[k]-.14))
        this.loss[k] += (1-this.loss[k])*erosion*burnRate
        // New debris gradually covers a sunken patch on landing.
        this.loss[k] *= 1-flash[k]*(1-fade)
        ash[k] += (dust-ash[k])*settle
        ash[k] *= 1-clear*(.16+.48*exposed)
        flash[k] *= fade
      }
      data[k*4] = Math.round(255*heat[k])
      data[k*4+1] = Math.round(255*ash[k])
      data[k*4+2] = Math.round(255*flash[k])
      data[k*4+3] = Math.round(255*this.loss[k])
    }
    this.ready = true
  }
}
