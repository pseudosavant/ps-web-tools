// Optional experimental two-scale student. Both masks use the same Small
// weights. Only the offline trainer has access to the XL predictions.
export function fusionShader(weights) {
  const active = [weights.hidden, weights.bias, weights.output]
  if (active.some(v => v.length !== 20)) throw Error('Incorrect fusion network dimensions')
  function scalar(n) {
    if (!Number.isFinite(n) || Math.abs(n)>100) throw Error('Invalid learned parameter')
    return n.toFixed(8)
  }
  const terms = weights.hidden.map((row,i) => {
    if (row.length !== 12) throw Error('Incorrect fusion features')
    const dot = ['x','y','z'].map((name,j) =>
      'dot('+name+',vec4('+row.slice(4*j,4*j+4).map(scalar).join(',')+'))')
    return 'v += '+scalar(weights.output[i])+' * max(0.,'+dot.join('+')+'+('+scalar(weights.bias[i])+'));'
  })
  return `
    vec2 readPair(vec2 p) {
      return vec2(textureLod(source, p, 0.).r, textureLod(matte, p, 0.).r);
    }
    vec2 around(vec2 delta, vec2 c, out vec2 deviation) {
      vec2 dx = vec2(delta.x, 0.), dy = vec2(0., delta.y);
      vec2 a = readPair(uv+dx), b = readPair(uv-dx), d = readPair(uv+dy), e = readPair(uv-dy);
      deviation = .25*(abs(a-c)+abs(b-c)+abs(d-c)+abs(e-c));
      return .25*(a+b+d+e);
    }
    void main() {
      vec2 c = readPair(uv);
      vec2 u = 4.*c*(1.-c);
      float bound = .18*max(u.x,u.y);
      float v = c.x;
      if (bound > 0. || c.x != c.y) {
        vec2 stepUV = 1./vec2(textureSize(source,0));
        vec2 diff,unused;
        vec2 nearMean = around(3.*stepUV,c,diff);
        vec2 midMean = around(16.*stepUV,c,unused);
        vec2 farMean = around(48.*stepUV,c,unused);
        vec4 x = 2.*vec4(c,u)-1.;
        vec4 y = 2.*vec4(nearMean,midMean)-1.;
        vec4 z = 2.*vec4(diff,farMean)-1.;
        v += ${scalar(weights.intercept)};
        ${terms.join('\n')}
        v = clamp(v,min(c.x,c.y)-bound,max(c.x,c.y)+bound);
      }
      result = vec4(clamp(v,0.,1.));
    }`
}
