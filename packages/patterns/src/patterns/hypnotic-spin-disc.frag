// =============================================================================
//   hypnotic-spin-disc — rotating radial-spoke disc illusion (animated)
//   Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel-space
//   coordinates after the layer's pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_spinPhase (the host runs
//   resolveModulatedParams BEFORE buildUniforms, so u_spinPhase already holds
//   the per-frame value). Neutral = 0 → static output matching CPU generate().
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same polar mapping, same hard floor() bucketing.

uniform float u_spinPhase;   // already-modulated rotation offset (turns)
uniform float u_spokes;      // angular spoke count
uniform float u_ringScale;   // ringDensity * granularity (radial ring scale)

const float HS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = length(p);
  float angle = atan(p.y, p.x);

  float ang01 = angle / HS_TWO_PI + 0.5 + u_spinPhase;
  float spokeBand = floor(ang01 * u_spokes);
  float ringBand = floor(rm * u_ringScale);

  float bucketF = spokeBand + ringBand;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(ang01 * u_spokes));
  }

  outColor = vec4(rgb, 1.0);
}
