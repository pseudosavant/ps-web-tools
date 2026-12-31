// A mouse is about 85 pixels long in the full-width brick room at 1080p.
// Build the body as one continuous surface from rump to nose. Dimensions
// below are thousandths of the firebox height. The tail and legs are
// separate so their bends don't stretch the fur pattern.
export function mouseMesh() {
  const vertices = [], indices = []
  const floor = [[-212,-80],[164,-80],[164,180],[-212,180]]
  for (const [x,z] of floor) vertices.push(x,0,z,0,1,0,-1,0)
  indices.push(0,1,2,2,3,0)

  function skin(kind,leg,rings,sides,sample) {
    const start = vertices.length/8
    for (let i=0;i<=rings;i++) for (let j=0;j<sides;j++) {
      const a = 2*Math.PI*j/sides, u = i/rings
      const p = sample(u,a)
      const v = Math.max(.0001,Math.min(.9999,u))
      const du = sample(v+.0001,a), dv = sample(v,a+.0001), q = sample(v,a)
      for (let k=0;k<3;k++) {
        du[k] -= q[k]
        dv[k] -= q[k]
      }
      const x = dv[1]*du[2]-dv[2]*du[1], y = dv[2]*du[0]-dv[0]*du[2], z = dv[0]*du[1]-dv[1]*du[0]
      const d = Math.hypot(x,y,z) || 1
      vertices.push(...p,x/d,y/d,z/d,kind,leg)
      if (i) {
        const l = start+i*sides+j, r = start+i*sides+(j+1)%sides
        indices.push(l-sides,r-sides,l,r-sides,r,l)
      }
    }
  }

  function oval(kind,x,y,z,w,h,d,angle=0,leg=0) {
    const c = Math.cos(angle), s = Math.sin(angle)
    skin(kind,leg,8,12,(u,a) => {
      const r = Math.sin(u*Math.PI)
      const dx = -w*Math.cos(u*Math.PI), dy = h*Math.cos(a)*r
      return [x+dx*c-dy*s,y+dx*s+dy*c,z+d*Math.sin(a)*r]
    })
  }

  // Longitudinal position, center height, vertical and lateral radii.
  const outline = [
    [-56,21,0,0],[-53,23,10,10],[-46,25,16,15],[-34,27,20.3,18],
    [-20,26,19,18],[-3,24,16.5,16],[12,24,15,14],[24,24,13.5,13],
    [34,24,13.4,12.3],[44,22,10,9.7],[54,18,5.5,5.5],[62,17,3,3],[64,17,0,0]
  ]
  skin(0,0,36,20,(u,a)=>{
    const t = u*(outline.length-1)
    const i = Math.min(Math.floor(t),outline.length-2), f = t-i
    const [x,y,r,d] = outline[i].map((b,k)=>{
      const a = outline[Math.max(0,i-1)][k], c = outline[i+1][k], d = outline[Math.min(outline.length-1,i+2)][k]
      return b+.5*f*(c-a+f*(2*a-5*b+4*c-d+f*(3*(b-c)+d-a)))
    })
    return [x,y+r*Math.cos(a),d*Math.sin(a)]
  })
  skin(1,0,32,8,(u,a)=>{
    const r = .62+2.2*u
    return [-172+121*u,1+r+15*u**8+r*Math.cos(a),r*Math.sin(a)]
  })
  oval(2,63,17,0,2.8,2.1,3.2)
  for (const side of [-1,1]) {
    // One ear swivels slightly forward. The recessed inner face
    // transmits light where the ear is thinnest.
    const xEar = side < 0 ? 30 : 24
    oval(3,xEar,36.5,side*10,7.4,9.5,2.35,.26)
    oval(4,xEar+.8,36.9,side*11.6,5.2,7,1.3,.26)
    oval(5,44,25.5,side*8.84,2.55,2.82,2.03)
    for (let j=-1;j<=1;j++) {
      oval(6,64,17.5+j*1.6,side*4,9,.25,.29,j*.218)
    }
    for (const fore of [-1,1]) {
      const leg = fore === 1 ? side : 2*side
      const x = fore === 1 ? 20 : -32
      const z = side*(fore === 1 ? 8 : 10)
      oval(0,x,15,z,fore === 1 ? 5 : 8,12.4,5.1,-fore*.29,leg)
      oval(2,x+2,6,z,2.7,5,2.8,fore*.31,leg)
      oval(2,x+6,2.05,z,fore === 1 ? 6 : 8,2,3.2,0,leg)
    }
  }
  return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices)}
}

// Use the same centerline for the tail and its shadow. The tip
// follows the changing gait after the hind feet have come to rest.
const carriage = `
uniform vec4 gait;
uniform vec4 paws;
uniform vec4 flick;

vec3 tailAt(float lag) {
  float wave = 7.4*lag-1.27*gait.x;
  float curl = lag*lag;
  float lift = .5+.5*sin(wave-.61);
  float bounce = 2.93*gait.y-325.*(paws.y+paws.w);
  return vec3(curl*(3.5+6.*flick.y),
    bounce*(1.-lag) + (lag-curl)*lift*lift*(22.+13.*gait.y)+curl*(2.+7.*flick.y),
    lag*(gait.w*16.+sin(wave)*11.));
}
`

const vertex = carriage + `
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 part;
uniform vec4 root;
uniform vec4 gesture;
out vec3 n;
out vec3 local;
out vec3 p;
flat out float kind;
flat out vec4 flame;

mat2 swivel(float angle) {
  float c = cos(angle), s = sin(angle);
  return mat2(c,s,-s,c);
}

void main() {
  local = position;
  kind = part.x;
  vec3 q = position;
  vec3 facing = normal;
  float speed = gait.y;
  float look = gesture.x, yaw = gesture.y, sniff = gesture.z, lean = gesture.w;
  // The spine dips at mid-stance as the other pair reaches full lift.
  float bounce = 1.48*speed-325.*(paws.y+paws.w);
  if (kind >= 0.) {
    float follow = 1.;
    bool rigid = kind > 1. && part.y == 0.;
    if (part.y != 0.) {
      // The upper leg follows the shoulder. Keep the heel and toes
      // entirely on their own trajectory through the weight transfer.
      vec2 paw = 1000.*((part.y == 1. || part.y == -2.) ? paws.xy : paws.zw);
      follow = smoothstep(4.1,23.,q.y);
      // Rock the toes just off the ground, then roll back onto the
      // pads. The hind ankle folds forward while the elbow folds back.
      float fore = abs(part.y) == 1. ? 1. : -1.;
      float flex = (1.-follow)*follow;
      float roll = paw.y*(.003*fore+.00185*paw.x);
      vec2 ankle = vec2(fore > 0. ? 22. : -30.,4.);
      mat2 toe = swivel(roll*(1.-follow));
      q.xy = ankle+toe*(q.xy-ankle);
      facing.xy = toe*facing.xy;
      q.x += mix(paw.x,.19*paw.x-1.65*lean,follow) - fore*flex*(3.5+1.09*paw.y);
      q.y += mix(paw.y,bounce+1.45*speed,follow);
      q.z += sign(part.y)*flex*(.5*paw.y+.06*abs(paw.x));
    } else if (kind == 1.) {
      q += tailAt(sat((-q.x-51.)/121.));
    } else {
      float tip = smoothstep(10.,59.,q.x);
      // The shoulders and hips travel with opposite diagonal pairs.
      // Keep part of the head motion independent of the moving spine.
      float hip = 1.-smoothstep(-37.,-9.,q.x);
      float reach = (paws.x-paws.z)*(.5-hip);
      float weight = (paws.y-paws.w)*(.5-hip);
      float flank = 1.-smoothstep(10.,37.,q.x);
      float sway = (1.-tip)*.065*reach;
      q.x += 170.*reach*flank*clamp(.064*q.z,-1.,1.)-1.65*lean;
      q.z -= 1000.*sway;
      q.y += bounce*(1.-.70*tip)+1.52*tip*lean;
      q.y += 31.*weight*q.z*flank;
      q.y += (1.-.62*tip)*(1.45*speed+.83*gait.z);
      // Settle back onto the haunches before pushing off again.
      q.y -= hip*(1.4*gait.z+1.55*max(lean,0.));
      q.x += hip*(.85*abs(lean)-1.25*gait.z);
      // Fan the whiskers slightly while sniffing. Each ear swivels
      // toward the nose so both inner faces follow the gaze.
      if (kind == 6. || (look > 0. && (kind == 3. || kind == 4.))) {
        float side = sign(q.z);
        vec2 hinge = kind == 6. ? vec2(55.,side*4.) : vec2(27.-3.*side,side*10.);
        float angle = kind == 6. ? .26+.92*look+.12*sniff : -1.14*look;
        mat2 turn = swivel(side*angle);
        q.xz = hinge+turn*(q.xz-hinge);
        facing.xz = turn*facing.xz;
        if (kind != 6. && side == root.w && flick.x > 0.) {
          // Pivot the outer and inner ear together at the scalp.
          vec2 base = vec2(29.,side*9.);
          mat2 tilt = swivel(side*.21*flick.x);
          q.yz = base+tilt*(q.yz-base);
          facing.yz = tilt*facing.yz;
        }
      }
      if (gait.z > 0.) {
        // Move the nose and the fur around it, with a smaller motion
        // at the roots of the whiskers. Keep the eyes and ears steady.
        float twitch = kind == 2. ? 1. : kind == 6. ? .6 : smoothstep(54.,64.,q.x);
        q.xy += twitch*sniff*vec2(.24,.68);
        float head = rigid ? 1. : smoothstep(7.,33.,q.x);
        // Breathe through the ribs and roll the skull, including the
        // nose, whiskers and ears, around its own long axis.
        if (kind == 0.) {
          float ribs = (1.-smoothstep(0.,27.,abs(q.x+7.)))*flick.w;
          q.z *= 1.+.023*ribs;
          q.y += .52*ribs*smoothstep(18.,36.,q.y);
        }
        mat2 cant = swivel(flick.z*head);
        q.yz = vec2(24.,0.)+cant*(q.yz-vec2(24.,0.));
        facing.yz = cant*facing.yz;
        mat2 raise = swivel(head*(.216*gait.z+.12*look));
        vec2 pivot = vec2(16.,24.);
        q.xy = pivot+raise*(q.xy-pivot);
        facing.xy = raise*facing.xy;
        q.z += tip*2.5*gait.z*(1.-look);
      }
    }
    if (yaw > 0. && q.x > 5. && follow > 0.) {
      // Bend the neck along a circular arc. The skull and features ride
      // its tangent as one rigid group, leaving the back and paws still.
      float along = rigid ? 31. : min(31.,q.x-5.);
      mat2 turn = swivel(yaw*along/31.);
      float c = turn[0].x, s = turn[0].y;
      vec2 spine = vec2(5.,0.)+(31./yaw)*vec2(s,s*s/(1.+c));
      q.xz = mix(q.xz,spine+turn*vec2(q.x-5.-along,q.z),follow);
      facing.xz = mix(facing.xz,turn*facing.xz,follow);
    }
  }
  n = facing*vec3(root.w,1.,1.);
  p = root.xyz+.001*q*vec3(root.w,1.,1.);
  flame = mix(firelight(1),firelight(root.x<0. ? 0 : 2),sat(abs(root.x)*1.6));
  float w = 1.-p.z/3.1;
  vec2 proj = p.xy+vec2(0.,.5*(w-1.));
  gl_Position = vec4(2.*(proj-lens.zw*w)/lens.xy-w,-p.z*.18,w);
}`

const fragment = carriage + `
uniform vec4 root;
in vec3 n;
in vec3 local;
in vec3 p;
flat in float kind;
flat in vec4 flame;
out vec4 result;

void main() {
  if (kind < 0.) {
    // Contact at the feet and a softer, longer cast away from the fire.
    vec2 u = local.xz;
    vec2 ray = (root.xz-flame.xz)*vec2(root.w,1.);
    float height = max(.31,flame.y-root.y);
    vec2 spot = u-28.*ray/height;
    float pool = exp2(-sq((u.x+6.)/42.)-sq(u.y/17.));
    float shade = exp2(-sq(spot.x/53.)-sq(spot.y/56.));
    float contact = .57*pool+.39*shade*sat(flame.w*1.55);
    if (u.x < -43. && u.x > -188.) {
      // Follow the curled tip across the stone. Soften the contact
      // as it lifts, displacing the shadow away from the fire.
      float lag = sat((-u.x-51.)/121.);
      lag = sat((-u.x-51.+lag*lag*(3.5+6.*flick.y))/121.);
      vec3 arc = tailAt(lag);
      float h = max(1.,1.62+2.2*(1.-lag)+15.*sq(sq(sq(1.-lag)))+arc.y);
      vec2 foot = vec2(-51.-121.*lag+arc.x,arc.z)+.44*h*ray/height;
      float width = 2.1+1.7*(1.-lag)+.41*h;
      vec2 d = (u-foot)/width;
      contact += .616*exp2(-dot(d,d))/(1.+.11*h);
    }
    if (abs(u.x) < 76. && abs(u.y)<42.) {
      // Diagonal paws travel together. Shift the darkest spot with
      // each foot and spread it while that paw is in the air.
      vec2 offset = u.x>0. ? vec2(26.,8.) : vec2(-26.,-10.);
      vec2 left = u-offset-vec2(1000.*paws.x,0.);
      vec2 right = u-vec2(offset.x,-offset.y)-vec2(1000.*paws.z,0.);
      vec2 fade = 1./(1.+173.*paws.yw);
      vec2 scale = vec2(.125,.235);
      vec2 a = left*scale, b = right*scale;
      contact += .423*dot(fade,exp2(-vec2(dot(a,a),dot(b,b))*fade));
    }
    result = vec4(.008,.004,.003,min(.91,contact));
    return;
  }
  vec3 eye = normalize(vec3(0.,.5,3.1)-p);
  vec3 normal = normalize(n);
  vec3 ray = flame.xyz-p;
  vec3 incident = normalize(ray);
  float heat = (.15*coals+1.63*flame.w)/(.38+dot(ray,ray));
  float edge = 1.-sat(dot(normal,eye));
  float key = sat(dot(normal,incident));
  float line = sat(dot(normal,vec3(-.37,.71,.58)));
  vec3 pigment = vec3(.36,.278,.225);
  float gloss = .03;
  if (kind == 0.) {
    float pale = 1.-smoothstep(12.,21.,local.y-.013*local.x);
    vec2 fiber = local.xy+vec2(.38,.9)*local.z;
    fiber.y -= local.x*(.0037*local.x-.11);
    vec4 noise = noise4(fiber*vec2(.0128,.0303));
    vec2 tufts = fiber*vec2(.022,.073)+.019*(noise.xy-.5);
    float fiberContrast = 1.-smoothstep(.57,1.56,fwidth(fiber.y));
    vec2 hair = noise4(tufts).zw;
    float fur = .76+.29*noise.z+.18*noise.w+.072*noise.y;
    fur += (.36*hair.x+.234*hair.y-.297)*fiberContrast;
    pigment *= fur;
    pigment = mix(pigment,vec3(.56,.469,.365),.7*pale);
    pigment += .17*edge*fur;
    float cheek = smoothstep(26.,47.,local.x)*(1.-smoothstep(15.,24.,local.y));
    pigment += vec3(.12,.102,.077)*cheek;
  } else if (kind == 5.) {
    pigment = vec3(.039,.023,.017);
    gloss = 1.;
  } else if (kind == 1.) pigment = vec3(.39,.24,.169);
  else if (kind == 3.) pigment = vec3(.49,.315,.228);
  else if (kind == 4.) pigment = vec3(.58,.265,.177);
  else if (kind == 6.) pigment = vec3(.34,.28,.22);
  else {
    pigment = vec3(.71,.394,.29);
    gloss = .095;
  }

  vec3 warm = vec3(1.,.52,.21);
  vec3 color = pigment*(.12+.218*line+.017*coals);
  color += warm*heat*(pigment*(.28+.61*key)+edge*(.087+.89*key));
  if (kind == 4. || kind == 3.) {
    float thin = smoothstep(31.,45.,local.y);
    float transmitted = (kind == 4. ? .46+.41*thin : .082*thin);
    color = color*(.69+.27*thin)+vec3(.37,.102,.045)*min(.95,heat)*transmitted;
  }
  vec3 halfLight = normalize(eye+vec3(-.61,.74,.65));
  color += gloss*pow(sat(dot(normal,halfLight)),24.);
  color *= .59+.41*smoothstep(0.,.021,p.y-root.y);
  result = vec4(color,1.);
}`

export class Mouse {
  constructor(gl,program) {
    const {vertices,indices} = mouseMesh()
    this.pass = program(gl,vertex,fragment)
    this.vao = gl.createVertexArray()
    this.count = indices.length
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW)
    for (let i=0; i<3; i++) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i,i === 2 ? 2 : 3,gl.FLOAT,false,32,i*12)
    }
    gl.bindVertexArray(null)
  }

  draw(renderer,pose) {
    const {gl} = renderer, {pass} = this
    renderer.use(pass)
    gl.uniform4f(pass.root,pose.x,pose.y,pose.z,pose.dir)
    gl.uniform4f(pass.gait,pose.phase,pose.speed,pose.curiosity,pose.bend)
    gl.uniform4fv(pass.paws,pose.paws)
    gl.uniform4f(pass.gesture,pose.look,pose.yaw,pose.sniff,pose.lean)
    gl.uniform4f(pass.flick,pose.flick,pose.tail,pose.tilt,pose.breath)
    gl.bindVertexArray(this.vao)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ZERO,gl.ONE)
    gl.drawElements(gl.TRIANGLES,6,gl.UNSIGNED_SHORT,0)
    gl.disable(gl.BLEND)
    gl.enable(gl.DEPTH_TEST)
    gl.drawElements(gl.TRIANGLES,this.count-6,gl.UNSIGNED_SHORT,12)
    gl.disable(gl.DEPTH_TEST)
    gl.bindVertexArray(null)
  }
}
