// =============================================================================
//   rule-line-scroll — horizontal ruled lines scrolling vertically (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_scrollPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_scrollPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same row coord, same hard floor() bucketing,
//   same thin-rule threshold against u_lineFrac).

// Rule period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_ruleScale;
// Fraction of each period that is the colored rule (rest is background).
uniform float u_lineFrac;
// Host-resolved vertical scroll offset. Neutral = 0 → static. NO time math.
uniform float u_scrollPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Row coordinate along the vertical normal (horizontal rules), plus scroll.
  float band = fragCoord.y / u_ruleScale + u_scrollPhase;
  float bucketF = floor(band);
  float frac = fract(band);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (frac < u_lineFrac) {
    if (u_modActive == 0.0) {
      // Static branch — hard rule index cycling through fg palette[1..7].
      int bucket = int(mod(bucketF, float(PALETTE_SIZE - 1)));
      bucket = clamp(bucket + 1, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      // Animated branch — smooth crossfade between adjacent fg rule colors.
      int i0 = int(mod(bucketF, float(PALETTE_SIZE - 1)));
      int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE - 1)));
      i0 = clamp(i0 + 1, 1, PALETTE_SIZE - 1);
      i1 = clamp(i1 + 1, 1, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), frac / u_lineFrac);
    }
  }

  outColor = vec4(rgb, 1.0);
}
