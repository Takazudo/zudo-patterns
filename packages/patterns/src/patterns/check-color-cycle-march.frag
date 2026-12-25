// =============================================================================
//   check-color-cycle-march — checkerboard colours marching by row (animated)
//   Checks & Plaids family, batch basic-145 (epic pgen#2934)
// =============================================================================
//
//   Lib chunks prepended by loader — DO NOT redeclare. patternFragCoord() from
//   transform. NO TIME MATH — motion comes from host-resolved u_marchPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, same parity test,
//   same hard floor() row bucketing.
//
//   Uniform list MUST match buildUniforms() return order.

uniform float u_cellScale;   // cells * granularity
uniform float u_marchPhase;  // host-resolved row march offset (neutral = 0)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = floor(p.y * u_cellScale);
  float col = floor(p.x * u_cellScale);

  float rowBucket = row + floor(u_marchPhase);
  float parity = mod(col + row, 2.0);
  float bandF = rowBucket + parity * 4.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_marchPhase));
  }

  outColor = vec4(rgb, 1.0);
}
