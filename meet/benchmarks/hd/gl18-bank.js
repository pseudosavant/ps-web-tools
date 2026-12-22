// Direct equivalent of the two uniform trials. Build just the selected
// programs. Keep one RGBA16F output per pass and reuse it across frames.
export function installBank18(ops,gpu,pass,target,coefficients,adapter=true,feature=true) {
  const {gl}=gpu
  function stage(shader,source,w,h) {
    const output=gpu.tensor(h,w,4)
    const destination=target(gl,output.texture,w,h)
    return {output,run(){shader.draw(destination,source.texture)}}
  }

  if(adapter)ops.DownAdapter=(x,down,adapt,{stride})=>{
    if(stride!==2 || x.c!==4)throw Error('Unexpected camera adapter')
    const shader=pass(gl,`
      uniform vec4 filters[36], adapter[4], bias, offset;
      void main() {
        ivec2 center=ivec2(gl_FragCoord.xy)*2;
        ivec2 size=textureSize(source,0);
        vec4 d=bias;
        for(int k=0;k<9;k++) {
          ivec2 q=center+ivec2(k%3-1,k/3-1);
          if(any(lessThan(q,ivec2(0))) || any(greaterThanEqual(q,size)))continue;
          vec4 v=texelFetch(source,q,0);
          d+=filters[k*4]*v.x+filters[k*4+1]*v.y+filters[k*4+2]*v.z+filters[k*4+3]*v.w;
        }
        d=max(d,vec4(0.));
        vec4 a=adapter[0]*d.x+adapter[1]*d.y+adapter[2]*d.z+adapter[3]*d.w+offset;
        result=vec4(a.xyz,0.);
      }`)
    gl.uniform4fv(shader.uniform('filters[0]'),coefficients(down.weights,144))
    gl.uniform4fv(shader.uniform('bias'),coefficients(down.bias,4))
    gl.uniform4fv(shader.uniform('adapter[0]'),coefficients(adapt.weights,16))
    gl.uniform4fv(shader.uniform('offset'),coefficients(adapt.bias,4))
    return stage(shader,x,Math.ceil(x.w/2),Math.ceil(x.h/2))
  }

  if(feature)ops.ConvExpand=(x,params)=>{
    if(x.c!==32 || x.texW!==8*x.w)throw Error('Unexpected camera features')
    const shader=pass(gl,`
      uniform vec4 filters[144];
      uniform vec2 bias;
      void main() {
        ivec2 center=ivec2(gl_FragCoord.xy);
        ivec2 size=textureSize(source,0)/ivec2(8,1);
        vec2 sum=bias;
        for(int k=0;k<9;k++) {
          ivec2 q=center+ivec2(k%3-1,k/3-1);
          if(any(lessThan(q,ivec2(0))) || any(greaterThanEqual(q,size)))continue;
          for(int g=0;g<8;g++) {
            vec4 v=texelFetch(source,ivec2(q.x*8+g,q.y),0);
            int i=(k*8+g)*2;
            vec4 a=filters[i],b=filters[i+1];
            sum+=a.xy*v.x+a.zw*v.y+b.xy*v.z+b.zw*v.w;
          }
        }
        result=vec4(max(sum,vec2(0.)),0.,0.);
      }`)
    const bias=coefficients(params.bias,2)
    gl.uniform4fv(shader.uniform('filters[0]'),coefficients(params.weights,576))
    gl.uniform2f(shader.uniform('bias'),bias[0],bias[1])
    return stage(shader,x,x.w,x.h)
  }
}
