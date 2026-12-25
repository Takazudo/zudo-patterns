// =============================================================================
//   plaid-warp-shift — plaid grid whose warp bands slide sideways (animated)
//   Checks & Plaids family, batch basic-145 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() comes from the
//   transform chunk.
//
//   NO TIME MATH — motion comes from host-resolved u_shiftPhase. The host runs
//   resolveModulatedParams BEFORE buildUniforms, so u_shiftPhase already holds
//   the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, same hard floor()
//   bucketing, same band weighting.
//
//   Uniform list MUST match buildUniforms() return order in plaid-warp-shift.ts.

uniform float u_bandScale;   // bands * granularity
uniform float u_shiftPhase;  // host-resolved warp scroll offset (neutral = 0)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float weftBand = floor(p.y * u_bandScale);
  float warpBand = floor(p.x * u_bandScale + u_shiftPhase);

  float bandF = warpBand + weftBand * 3.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent warp buckets.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(p.x * u_bandScale + u_shiftPhase));
  }

  outColor = vec4(rgb, 1.0);
}
