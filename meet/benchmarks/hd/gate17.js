// Trust an XL reference only where the current neighborhood supports it.
// The learned interpolation stays between the current and reference masks.
export function gate17(fit, {trust=1, floor=0}={}) {
  const {rows,bias}=fit
  const n=rows?.[0]?.length-2
  if (![12,16,20].includes(n) || ![8,12,16].includes(rows.length) ||
      !Number.isFinite(bias) || !rows.every(r=>r.length===n+2 && r.every(Number.isFinite)) ||
      !(trust>0 && trust<=1 && floor>=0 && floor<=1)) throw Error('Invalid temporal gate')
  const f=a=>a.toFixed(9)
  const layers=rows.map(row=>{
    const groups=Array.from({length:n/4},(_,i)=>'dot(f'+i+',vec4('+row.slice(i*4,i*4+4).map(f).join(',')+'))')
    return 'z += '+f(row[n+1])+'*max(0.,'+f(row[n])+'+'+groups.join('+')+');'
  })
  return `
    uniform float age;
    uniform highp sampler2D risk16;
    vec4 support17(float radius, float a, float b) {
      vec2 r=vec2(radius)/vec2(textureSize(matte,0));
      vec4 s=vec4(0.);
      for(int i=0;i<4;i++){
        vec2 offset=i<2 ? vec2(r.x,0.) : vec2(0.,r.y);
        vec2 p=uv+((i&1)==0 ? offset : -offset);
        vec4 now=textureLod(matte,p,0.), prev=textureLod(backdrop,p,0.);
        vec3 delta=now.gba-prev.gba;
        s.x=max(s.x,abs(now.r-a));
        s.y+=.25*abs(now.r-prev.r);
        s.z+=18.*dot(delta,delta);
        s.w+=.25*abs(prev.r-b);
      }
      return min(s,vec4(1.));
    }
    void main(){
      float a=textureLod(matte,uv,0.).r;
      vec4 old=textureLod(backdrop,uv,0.);
      float b=old.r;
      vec3 rgb=textureLod(source,uv,0.).rgb;
      float risk=textureLod(risk16,uv,0.).r;
      if(abs(a-b)<.004 || max(risk,abs(a-b))<${f(floor)}) {
        result=vec4(a,rgb);
        return;
      }
      vec4 f0=vec4(a,b,abs(a-b),age*.25);
      vec4 f1=vec4(risk,4.*a*(1.-a),4.*b*(1.-b),min(1.,6.*distance(rgb,old.gba)));
      vec4 f2=support17(2.,a,b);
      ${n>=16?'vec4 f3=support17(8.,a,b);':''}
      ${n>=20?'vec4 f4=support17(24.,a,b);':''}
      float z=${f(bias)};
      ${layers.join('\n      ')}
      float w=${f(trust)}/(1.+exp(-z));
      result=vec4(mix(a,b,w),rgb);
    }`
}
