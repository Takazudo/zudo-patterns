// =============================================================================
//   marble-vein-drift — flowing marble veins (animated)
//   GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coordinates.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_veinPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() output — same centered mapping, same sine warp, same hard floor()
//   bucketing (no mix() in the static branch).

uniform float u_freq;       // veinFrequency * granularity (folded)
uniform float u_veinPhase;  // host-resolved drift phase; neutral = 0
uniform float u_warpAmount;

const float MV_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Cross-warp: second ridge bends the first.
  float warp = sin(p.y * u_freq * MV_TWO_PI) * u_warpAmount;
  float ridge = p.x * u_freq + warp + u_veinPhase;

  float bucketF = floor(ridge);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(ridge));
  }

  outColor = vec4(rgb, 1.0);
}
