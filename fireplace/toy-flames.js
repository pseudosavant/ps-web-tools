import { vertex } from './flames.js'

// Each flame is a cluster of three curved, molded pieces. Ring vertices
// share their positions and have a shallow crease down the middle.
export function molding(rows = 16, sides = 12) {
  const vertices = [], indices = []
  for (const tine of [0,1,-1]) {
    for (let y=0; y<=rows; y++) {
      for (let j=0; j<sides; j++) {
        const theta = j*2*Math.PI/sides
        const a = vertices.length/4, b = j+1 < sides ? a+1 : a+1-sides
        vertices.push(Math.cos(theta),Math.sin(theta),y/rows,tine)
        if (y) indices.push(a-sides,a,b-sides,b-sides,a,b)
      }
    }
  }
  return {vertices:new Float32Array(vertices), indices:new Uint16Array(indices)}
}

const flameVertex = `
layout(location=0) in vec4 shape;
uniform vec4 logs[14];
uniform vec4 source[7];
out vec3 surface;
out vec3 mold;
flat out float heat;

void main() {
  int index = gl_InstanceID/3;
  vec4 head = logs[2*index];
  vec3 end = logs[2*index+1].xyz;
  float gas = source[index].w;
  if (gas < .009 || head.w < .003) {
    gl_Position = vec4(3.,3.,3.,1.);
    return;
  }
  float seed = float(gl_InstanceID+1);
  float u = .155 + .345*float(gl_InstanceID%3);
  vec3 root = mix(head.xyz,end,u);
  root.y += .61*head.w;
  root.z += (.18 + .52*sin(seed*7.83))*head.w;
  vec2 xy = (root.xy-vec2(0.,.5))/(1.-root.z/3.1)+vec2(0.,.5);
  vec3 column = textureLod(field,toUV(xy+vec2(0.,.094)),3.6).rgb;
  vec2 draft = noise4(vec2(.048*t+seed*.29,.216*t+seed*.078)).rg;
  heat = min(1.,dot(column,vec3(.76))+.3*draft.x);
  float strength = sat(gas*(.28+.91*power));
  float reach = (.19+.27*heat+.135*draft.x) * strength;
  if (index >= 2) reach *= .73;
  reach *= .92+.215*sin(seed*23.71);
  float height = max(.0,min(.966-root.y,reach));
  float size = strength*(.045+.034*heat+.031*draft.y);
  float h = shape.z;
  float branch = shape.w;
  float side = abs(branch);
  float s = h*(1.-side*(.32+.12*branch+.084*sin(seed))) + side*.05;
  float sway = .44*sin(t*3.3+seed) + .62*(draft.y-.5);
  float curve = sin(s*6.4+seed*7.32+.53*sin(t*2.26+seed))*.57*s;
  float spread = branch*(s*.74+.65*smoothstep(.08,.57,h));
  float radius = (.45+.61*sin(pow(h,.7)*3.14159))*(1.-h*h)*(.99-.52*side);
  float offset = spread+curve+sway*s*s - root.x*s*.8;
  float turn = seed*5.63 + .23*sin(2.2*t+seed);
  vec2 point = vec2(offset + shape.x*radius,shape.y*radius*.49+branch*.14);
  vec2 orient = .47*sin(turn)*vec2(-point.y,point.x);
  surface = root + vec3((point.x+orient.x)*size,s*height,(point.y+orient.y)*size);
  mold = vec3(shape.x,h,side);
  float w = 1.-surface.z/3.1;
  vec2 p = surface.xy+vec2(0.,.5*(w-1.));
  gl_Position = vec4(2.*(p-lens.zw*w)/lens.xy-w,-.36*surface.z,w);
}`

const plastic = `
in vec3 surface;
in vec3 mold;
flat in float heat;
uniform int look;
out vec4 result;
void main() {
  vec3 n = normalize(cross(dFdx(surface),dFdy(surface)));
  vec3 eye = normalize(vec3(0.,.5,3.1)-surface);
  float edge = 1.-sat(dot(eye,n));
  float seam = abs(mold.x);
  float band = mold.y+.14*mold.z+.27*seam;
  float yellow = 1.-smoothstep(.21,.78,band-.16*heat);
  vec3 tint = mix(vec3(1.,.096,.008),vec3(1.,.86,.19),yellow);
  float ridge = 1.-smoothstep(.0,.215,abs(seam-.68));
  float hot = 1.-smoothstep(.31,.56,1.2*seam+.58*mold.y);
  tint += vec3(.17,.32,.27)*hot;
  tint *= 1.-.37*edge-.21*ridge;
  tint += vec3(.24,.33,.15)*smoothstep(.76,.98,seam);
  float glint = dot(reflect(-eye,n),normalize(vec3(-.48,.47,.66)));
  tint += vec3(.82,.83,.7)*pow(sat(glint),15.);
  if (look == 2) tint = mix(tint,vec3(.08,.64,1.),1.-smoothstep(.11,.48,mold.y));
  result = vec4(tint,sat((surface.z+.65)/1.4));
}`

// The pieces provide the flame shapes. Retain a soft warm halo cast by
// the same live field, without drawing a photographic flame on top.
const glow = `
in vec2 uv;
layout(location=0) out vec4 rear;
layout(location=1) out vec4 middle;
layout(location=2) out vec4 front;
layout(location=3) out vec4 optics;
void main() {
  float strength = dot(textureLod(field,uv,5.).rgb,vec3(.49));
  rear = middle = front = vec4(0.);
  optics = vec4(vec2(128./255.),strength,1.);
}`

export class ToyFlames {
  constructor(gl,program) {
    const {vertices,indices} = molding()
    this.pass = program(gl,flameVertex,plastic)
    this.glow = program(gl,vertex,glow)
    this.vao = gl.createVertexArray()
    gl.bindVertexArray(this.vao)
    this.vertices = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER,this.vertices)
    gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0,4,gl.FLOAT,false,16,0)
    this.indices = gl.createBuffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this.indices)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW)
    gl.bindVertexArray(null)
    this.count = indices.length
  }

  draw(renderer,look) {
    const {gl} = renderer, {pass} = this
    renderer.use(pass)
    gl.uniform4fv(pass.logs,renderer.beams)
    gl.uniform4fv(pass.source,renderer.source)
    gl.uniform1i(pass.look,look)
    gl.bindVertexArray(this.vao)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.ONE,gl.ONE_MINUS_SRC_COLOR,gl.ONE,gl.ZERO)
    gl.drawElementsInstanced(gl.TRIANGLES,this.count,gl.UNSIGNED_SHORT,0,3*renderer.endpoints.length)
    gl.disable(gl.BLEND)
    gl.bindVertexArray(null)
  }

  release(gl) {
    gl.deleteBuffer(this.vertices)
    gl.deleteBuffer(this.indices)
    gl.deleteVertexArray(this.vao)
    gl.deleteProgram(this.pass.handle)
    gl.deleteProgram(this.glow.handle)
  }
}
