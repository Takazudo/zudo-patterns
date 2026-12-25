// =============================================================================
//   double-line-drift — paired double-rule lines drifting sideways (animated)
//   Batch 276 — stripes-lines +5 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_driftPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_driftPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel. Each period holds TWO thin rules: one at
//   frac < u_lineFrac, one at frac in [u_gap, u_gap + u_lineFrac). Both drift by
//   the host phase. Rule color cycles through fg palette[1..7]; gaps are bg.

// Pair period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_pairScale;
// Fraction of each period that each rule occupies.
uniform float u_lineFrac;
// Fractional offset of the second rule within the period (the inner gap).
uniform float u_gap;
// Host-resolved drift offset (pair units). Neutral = 0 → static. NO time math.
uniform float u_driftPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Pair coordinate along the stripe normal (vertical pairs), plus drift.
  float band = fragCoord.x / u_pairScale + u_driftPhase;
  float bucketF = floor(band);
  float frac = fract(band);

  // Two rules per period: first rule near frac=0, second rule near frac=u_gap.
  bool rule1 = frac < u_lineFrac;
  bool rule2 = (frac >= u_gap) && (frac < u_gap + u_lineFrac);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (rule1 || rule2) {
    if (u_modActive == 0.0) {
      // Static branch — hard rule color cycling through fg palette[1..7].
      int bucket = int(mod(bucketF, float(PALETTE_SIZE - 1)));
      bucket = clamp(bucket + 1, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      // Animated branch — smooth crossfade between adjacent fg rule colors.
      // Local fraction within the active rule drives the blend.
      float local = rule1 ? (frac / u_lineFrac) : ((frac - u_gap) / u_lineFrac);
      int i0 = int(mod(bucketF, float(PALETTE_SIZE - 1)));
      int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE - 1)));
      i0 = clamp(i0 + 1, 1, PALETTE_SIZE - 1);
      i1 = clamp(i1 + 1, 1, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), local);
    }
  }

  outColor = vec4(rgb, 1.0);
}
