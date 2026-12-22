// This generator runs in the benchmark worker. XL and its second opinion
// can use different input and output representations on a shared device.
export function rescueShaders18(width,height,w,h,packed,scalar,downsample,mode) {
  const rgb=packed?'u32':'vec4h'
  const alpha=scalar?'f16':'vec4h'
  const value=scalar?'':'.r'
  const camera=`
    const bigDim = vec2u(${width}u,${height}u);
    const hintDim = vec2u(${w}u,${h}u);
    fn keyRGB(i:u32) -> vec3f {
      return ${packed?'vec3f(vec3h(unpack4x8unorm(cameraRGB[i]).xyz))':'vec3f(cameraRGB[i].rgb)'};
    }`
  const base='enable f16;'+camera
  const census=`
    var<workgroup> cores: atomic<u32>;
    var<workgroup> outlines: atomic<u32>;
    fn probe(k:u32, size:vec2u) -> u32 {
      let p = size * (2u * vec2u(k%64u,k/64u) + 1u) / 128u;
      return p.y * size.x + p.x;
    }
    fn classify(a:f32) -> vec2u {
      return select(vec2u(0u),vec2u(1u),vec2f(a)>vec2f(.75,.25));
    }`

  // One 64x64 stratified sample on each current XL matte. Clear all old
  // hints as soon as XL recovers. If a check was not scheduled, a stale
  // hint must pass both this cut test and per-pixel color rejection.
  const gate=base+census+`
    @group(0) @binding(0) var<storage,read> xl: array<${alpha}>;
    @group(0) @binding(1) var<storage,read> cameraRGB: array<${rgb}>;
    @group(0) @binding(2) var<storage,read> hintRGB: array<vec4h>;
    @group(0) @binding(3) var<storage,read_write> commands: array<vec4u>;
    @group(0) @binding(4) var<storage,read_write> projection: vec4u;
    @group(0) @binding(5) var<uniform> schedule: vec2f;
    fn sameScene() -> bool {
      var drift = 0.;
      for (var i = 0u; i < 9u; i++) {
        let t = 2u * vec2u(i%3u,i/3u) + 1u;
        let p = bigDim * t / 6u;
        let q = hintDim * t / 6u;
        let d = abs(keyRGB(p.y*bigDim.x+p.x)-vec3f(hintRGB[q.y*hintDim.x+q.x].rgb));
        drift += max(d.r,max(d.g,d.b));
      }
      return drift <= 1.4;
    }
    @compute @workgroup_size(256)
    fn gate(@builtin(local_invocation_index) lane:u32) {
      var count=vec2u(0u);
      for (var k=lane; k<4096u; k+=256u) {
        count += classify(f32(xl[probe(k,bigDim)]${value}));
      }
      atomicAdd(&cores,count.x);
      atomicAdd(&outlines,count.y);
      workgroupBarrier();
      let low = atomicLoad(&cores) < 64u && atomicLoad(&outlines) < 128u;
      let due = schedule.y > .5;
      if (lane < arrayLength(&commands)) {
        commands[lane].x = select(0u,commands[lane].w,low && due);
      }
      if (lane == 0u) {
        let seen = projection.w == 1u || projection.w == 3u;
        let reuse = low && !due && schedule.x > 0. && seen && sameScene();
        let status = select(select(0u,4u,low),3u,reuse);
        projection = vec4u(select(0u,bigDim.x/8u,reuse),bigDim.y/8u,1u,status);
      }
    }`

  const ingest=`enable f16;
    ${downsample}
    @group(0) @binding(2) var<storage,read_write> hintRGB: array<vec4h>;
    @compute @workgroup_size(8,8)
    fn feed(@builtin(global_invocation_id) id:vec3u) {
      let size = vec2f(${w},${h});
      let uv = (vec2f(id.xy)+.5) / size;
      hintRGB[id.y*${w}u+id.x] = vec4h(vec4f(box(uv,size),1.));
    }`

  // A diffuse glow or a large disagreement with XL is insufficient to
  // reclassify a background. Require a small, confident core.
  const guard=rescueGuard18(mode,rgb,camera)
  const judge=`enable f16;${census}
    @group(0) @binding(0) var<storage,read> hintAlpha: array<vec4h>;
    @group(0) @binding(1) var<storage,read_write> projection: vec4u;
    ${guard.declarations??''}
    @compute @workgroup_size(256)
    fn judge(@builtin(local_invocation_index) lane:u32) {
      var count=vec2u(0u);
      ${guard.initial??''}
      for (var k=lane; k<4096u; k+=256u) {
        let a = f32(hintAlpha[probe(k,vec2u(${w}u,${h}u))].r);
        count += classify(a);
        ${guard.sample??''}
      }
      atomicAdd(&cores,count.x);
      atomicAdd(&outlines,count.y);
      ${guard.submit??''}
      workgroupBarrier();
      if (lane == 0u) {
        let strong = atomicLoad(&cores);
        let support = atomicLoad(&outlines);
        ${guard.evaluate??''}
        let ok = strong >= 8u && support <= 1024u && strong*2u >= support${guard.evaluate?' && accepted':''};
        projection = vec4u(select(0u,${width/8}u,ok),${height/8}u,1u,select(2u,1u,ok));
      }
    }`

  // Add opacity on the XL grid before the regular history correction and
  // full-camera joint upsampler. Keep the original XL color at every pixel.
  const merge=base+`
    @group(0) @binding(0) var<storage,read_write> xl: array<${alpha}>;
    @group(0) @binding(1) var<storage,read> cameraRGB: array<${rgb}>;
    @group(0) @binding(2) var<storage,read> hintAlpha: array<vec4h>;
    @group(0) @binding(3) var<storage,read> hintRGB: array<vec4h>;
    @group(0) @binding(4) var<uniform> schedule: vec2f;
    @compute @workgroup_size(8,8)
    fn merge(@builtin(global_invocation_id) id:vec3u) {
      let i = id.y*bigDim.x+id.x;
      let a = f32(xl[i]${value});
      let color = keyRGB(i);
      let cell = (vec2f(id.xy)+.5)*vec2f(hintDim)/vec2f(bigDim)-.5;
      let lo = vec2i(floor(cell));
      let f = fract(cell);
      var sum = vec2f(0.);
      for (var k=0; k<4; k++) {
        let corner = vec2i(k&1,k>>1u);
        let q = vec2u(clamp(lo+corner,vec2i(0),vec2i(hintDim)-1));
        let j = q.y*hintDim.x+q.x;
        let d = color-vec3f(hintRGB[j].rgb);
        let diff = dot(d,d);
        let space = 1.-abs(f-vec2f(corner));
        let weight = space.x*space.y/(1.+45.*diff);
        let trust = select(1.-smoothstep(.0108,.0675,diff),1.,schedule.y > .5);
        sum += weight*vec2f(f32(hintAlpha[j].r)*trust,1.);
      }
      xl[i]${value} = f16(max(a,clamp(sum.x/sum.y,0.,1.)));
    }`
  return {gate,ingest,judge,merge}
}

// Two independent vetoes reuse the 64 by 64 support sample. Both operate
// on fresh HD predictions only. Neither changes the raw XL foreground.
export function rescueGuard18(mode,rgb,camera) {
  if (mode==='rescueShape18') return {
    declarations:'var<workgroup> moments: array<atomic<u32>,5>;',
    initial:'var totals=vec4u(0u); var product=0u;',
    sample:`if (a > .25) {
          let point = vec2u(k%64u,k/64u);
          totals += vec4u(point,point*point);
          product += point.x*point.y;
        }`,
    submit:`atomicAdd(&moments[0],totals.x);
      atomicAdd(&moments[1],totals.y);
      atomicAdd(&moments[2],totals.z);
      atomicAdd(&moments[3],totals.w);
      atomicAdd(&moments[4],product);`,
    // A filled ellipse has area 4*pi*sqrt(det(covariance)). Give each
    // occupied square its own 1/12 pixel variance. Reject support that
    // fills less than half its moment-equivalent ellipse.
    evaluate:`let mass = max(1.,f32(support));
        let center = vec2f(f32(atomicLoad(&moments[0])),f32(atomicLoad(&moments[1])))/mass;
        let second = vec2f(f32(atomicLoad(&moments[2])),f32(atomicLoad(&moments[3])))/mass;
        let variance = max(vec2f(0.),second-center*center)+vec2f(1./12.);
        let cov = f32(atomicLoad(&moments[4]))/mass-center.x*center.y;
        let spread = sqrt(max(0.,variance.x*variance.y-cov*cov));
        let accepted = mass >= 6.2831853*spread;`
  }
  if (mode==='rescueMotion18') return {
    declarations:`@group(0) @binding(2) var<storage,read> cameraRGB: array<${rgb}>;
    @group(0) @binding(3) var previous: texture_2d<f32>;
    @group(0) @binding(4) var<uniform> continuity: vec2f;
    ${camera}
    var<workgroup> foregroundMoves: atomic<u32>;
    var<workgroup> backgroundMoves: atomic<u32>;
    fn difference(p:vec2u) -> f32 {
      let d = abs(keyRGB(p.y*bigDim.x+p.x)-textureLoad(previous,p,0).gba);
      return max(d.r,max(d.g,d.b));
    }
    fn continuous() -> bool {
      var scene = 0.;
      for (var k=0u; k<9u; k++) {
        scene += difference(bigDim*(2u*vec2u(k%3u,k/3u)+1u)/6u);
      }
      return continuity.x > 0. && scene <= 1.4;
    }`,
    initial:'var activity=vec2u(0u);',
    sample:`let p = bigDim*(2u*vec2u(k%64u,k/64u)+1u)/128u;
        if (difference(p) > .08) {
          activity += select(vec2u(0u,1u),vec2u(1u,0u),a > .25);
        }`,
    submit:`atomicAdd(&foregroundMoves,activity.x);
      atomicAdd(&backgroundMoves,activity.y);`,
    evaluate:`let moving = atomicLoad(&foregroundMoves);
        let outside = f32(atomicLoad(&backgroundMoves))/max(1.,4096.-f32(support));
        let accepted = continuous() && moving >= 2u && f32(moving) >= f32(support)*(.02+1.5*outside);`
  }
  return {}
}
