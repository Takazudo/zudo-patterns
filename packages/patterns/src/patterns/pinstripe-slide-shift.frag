// =============================================================================
//   pinstripe-slide-shift — interleaved pinstripes sliding opposite ways (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_slidePhase. The host runs
//   resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same parity, same band coord, same hard floor()).

// Pinstripe period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Row-band height in pixels = rowHeight / granularity (folded host-side).
uniform float u_rowScale;
// Host-resolved slide offset. Neutral = 0 → static output. NO time math.
uniform float u_slidePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Row parity selects slide direction: even +phase, odd −phase.
  float rowParity = mod(floor(fragCoord.y / u_rowScale), 2.0);
  float dir = rowParity < 0.5 ? 1.0 : -1.0;

  float band = fragCoord.x / u_stripeScale + dir * u_slidePhase;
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
