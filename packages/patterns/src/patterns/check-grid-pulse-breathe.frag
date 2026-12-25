// =============================================================================
//   check-grid-pulse-breathe — checkerboard concentric pulse rings (animated)
//   Checks & Plaids family, batch basic-145 (epic pgen#2934)
// =============================================================================
//
//   Lib chunks prepended by loader — DO NOT redeclare. patternFragCoord() from
//   transform. NO TIME MATH — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, same Chebyshev
//   ring metric (max(|col|,|row|)), same parity test, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms() return order.

uniform float u_cellScale;   // cells * granularity
uniform float u_pulsePhase;  // host-resolved ring pulse offset (neutral = 0)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = floor(p.y * u_cellScale);
  float col = floor(p.x * u_cellScale);

  float ring = max(abs(col), abs(row));
  float parity = mod(col + row, 2.0);
  float bandF = ring + floor(u_pulsePhase) + parity * 4.0;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_pulsePhase));
  }

  outColor = vec4(rgb, 1.0);
}
