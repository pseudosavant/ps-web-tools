// The uncertainty pass runs once on a small grid. Only selected
// fragments do the neighborhood work in the camera-resolution pass.
export function correction17(gl,pass,target,width,height,settings,guidance) {
  const grid=pass(gl,settings.map+`
    void main(){result=vec4(uncertainty16(matte,uv));}`)
  const make=(w,h,format)=>{
    const tex=gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,tex)
    gl.texStorage2D(gl.TEXTURE_2D,1,format,w,h)
    return target(gl,tex,w,h)
  }
  const map=make(width/4,height/4,gl.R8)
  const level=settings.level && make(width*1.5,height*1.5,gl.RGBA8)
  const lift=level && pass(gl,`
    ${guidance}
    ${settings.local}
    void main(){
      vec3 rgb=textureLod(source,uv,0.).rgb;
      float alpha=textureLod(matte,uv,0.).r;
      if(alpha>0. && alpha<1.) alpha=clamp(guided(uv,rgb),0.,1.);
      result=vec4(local17(uv,rgb,alpha,textureLod(guide,uv,0.).r),rgb);
    }`)
  function refresh(source,matte) {
    grid.draw(map,source,matte)
    if(!level) return matte
    lift.draw(level,source,matte,null,map.texture)
    return level.texture
  }
  return {refresh,map:map.texture}
}
