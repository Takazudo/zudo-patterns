// =============================================================================
//   agate-band-drift — drifting agate bands (animated)
//   GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coordinates.
//
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() — same centered mapping, same sin undulation, same hard floor()
//   bucketing.

uniform float u_bandDensity; // bandDensity * granularity (folded)
uniform float u_driftPhase;  // host-resolved drift phase; neutral = 0
uniform float u_undulation;
uniform float u_waveCount;

const float AG_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float wave = sin(p.x * u_waveCount * AG_TWO_PI) * u_undulation;
  float band = p.y * u_bandDensity + wave + u_driftPhase;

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
