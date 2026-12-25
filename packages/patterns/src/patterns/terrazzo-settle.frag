// =============================================================================
//   terrazzo-settle — settling terrazzo chips (animated)
//   GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coordinates.
//
//   NO TIME MATH — motion comes from host-resolved u_settlePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() — same centered grid, same per-chip hash21, same hard floor()
//   bucketing.

uniform float u_chipDivisions; // chipDivisions * granularity (folded)
uniform float u_settlePhase;   // host-resolved settle phase; neutral = 0
uniform float u_colorSpread;

// Deterministic 0..1 hash of two values. Mirrors hash21() in the .ts.
float tsHash21(float a, float b) {
  return fract(sin(a * 12.9898 + b * 78.233) * 43758.5453);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float col = floor(p.x * u_chipDivisions);
  float row = floor(p.y * u_chipDivisions);

  float h = tsHash21(col, row);
  float band = h * u_colorSpread + u_settlePhase;

  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
