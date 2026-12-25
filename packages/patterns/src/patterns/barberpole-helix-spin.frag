// =============================================================================
//   barberpole-helix-spin — helical barber-pole stripes (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_spinPhase. The host runs
//   resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same band coord, same hard floor() bucketing).

// Stripe period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Helix steepness — how much the band slants per pixel of height.
uniform float u_helix;
// Host-resolved band offset. Neutral = 0 → static output. NO time math.
uniform float u_spinPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Steep diagonal band — x drives the pole, y*helix slants the helix.
  float band = (fragCoord.x + fragCoord.y * u_helix) / u_stripeScale + u_spinPhase;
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
