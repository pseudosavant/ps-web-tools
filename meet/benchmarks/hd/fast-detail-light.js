// Eight stratified samples per 4 × 4 blur input cell. Select one diagonal
// pair per quadrant. Alternate the diagonals both within and between cells
// so each row, column and checkerboard phase carries equal energy. The
// phase stays fixed across frames. Only the blur pass uses this filter.
export const sparseLinear = `
  vec3 linearTap(ivec2 q) {
    ivec2 last = textureSize(source, 0) - 1;
    vec3 c = texelFetch(source, clamp(q, ivec2(0), last), 0).rgb;
    // Fit the nonlinear section of sRGB by least squares, constrained at
    // both endpoints. Max round-trip error under 0.07 of one 8-bit step.
    vec3 linear = .00101970542 + c * (.02865669029 + c * (.56083757679
                + c * (.52271689746 - .11323086996 * c)));
    return mix(linear, c / 12.92, lessThanEqual(c, vec3(.04045)));
  }
  vec3 linearRGB(vec2 p) {
    ivec2 center = ivec2(floor(p * vec2(textureSize(source, 0)) + .5));
    ivec2 cell = ivec2(gl_FragCoord.xy);
    bool diagonal = (p.x > uv.x) == (p.y > uv.y);
    bool flip = ((cell.x ^ cell.y) & 1) != 0;
    int dy = diagonal == flip ? 1 : 0;
    return .5 * (linearTap(center - ivec2(1, dy)) + linearTap(center - ivec2(0, 1-dy)));
  }`
