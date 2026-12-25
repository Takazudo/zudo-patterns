// =============================================================================
//   gingham-fade-pulse-cycle — gingham check cycling its palette (animated)
//   Checks & Plaids family, batch basic-145 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Lib chunks are prepended
//   by the loader — DO NOT redeclare. patternFragCoord() comes from transform.
//
//   NO TIME MATH — motion comes from host-resolved u_cyclePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, same even/odd
//   check test, same hard floor() bucketing.
//
//   Uniform list MUST match buildUniforms() return order.

uniform float u_checkScale;  // checks * granularity
uniform float u_cyclePhase;  // host-resolved palette cycle offset (neutral = 0)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Even/odd check test — mod(floor(coord), 2.0) == 0.0 → on.
  float weftOn = mod(floor(p.y * u_checkScale), 2.0) == 0.0 ? 1.0 : 0.0;
  float warpOn = mod(floor(p.x * u_checkScale), 2.0) == 0.0 ? 1.0 : 0.0;

  float level = warpOn + weftOn;            // 0,1,2 = gap/thread/overlap
  float bandF = level * 2.0 + floor(u_cyclePhase);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_cyclePhase));
  }

  outColor = vec4(rgb, 1.0);
}
