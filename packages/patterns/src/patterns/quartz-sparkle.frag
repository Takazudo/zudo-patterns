// =============================================================================
//   quartz-sparkle — twinkling quartz grid (animated)
//   GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coordinates.
//
//   NO TIME MATH — motion comes from host-resolved u_sparklePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() — same centered grid, same banded color bucket, same hashed hard
//   sparkle threshold (hash21 mirrors the JS hash21).

uniform float u_cellDivisions;  // cellDivisions * granularity (folded)
uniform float u_sparklePhase;   // host-resolved sparkle phase; neutral = 0
uniform float u_sparkleDensity;

const float QS_SPARKLE_GAIN = 1.6;

// Deterministic 0..1 hash of two values. Mirrors hash21() in the .ts.
float qsHash21(float a, float b) {
  return fract(sin(a * 12.9898 + b * 78.233) * 43758.5453);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float col = floor(p.x * u_cellDivisions);
  float row = floor(p.y * u_cellDivisions);

  float band = col + row;
  float bucketF = floor(band);

  float h = qsHash21(col, row);
  float scintilla = fract(h + u_sparklePhase);
  float lit = scintilla < u_sparkleDensity ? QS_SPARKLE_GAIN : 1.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket) * lit;
  } else {
    // Animated branch keeps the same hard sparkle; cell color is index-banded
    // so there is no adjacent-bucket mix to smooth here.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket) * lit;
  }

  outColor = vec4(min(rgb, vec3(1.0)), 1.0);
}
