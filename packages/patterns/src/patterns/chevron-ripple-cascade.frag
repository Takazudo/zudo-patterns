// =============================================================================
//   chevron-ripple-cascade — nested chevron rings rippling outward (animated)
//   Batch 279 — zigzag-chevron +5 (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_ripplePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_ripplePhase already holds the per-frame value (default 0 → static).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same chevron distance, same hard floor()).

// Chevron ring spacing in pixels = ringWidth / granularity (folded host-side).
uniform float u_ringScale;
// Chevron half-angle factor — how much x folds into the V (steepness).
uniform float u_slope;
// Host-resolved ring offset (outward cascade). Neutral = 0 → static. NO time math.
uniform float u_ripplePhase;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 center = u_resolution * 0.5;
  vec2 d = fragCoord - center;

  // Chevron distance: vertical distance plus folded horizontal distance forms
  // nested V (chevron) contours pointing along +y.
  float chev = abs(d.y) + abs(d.x) * u_slope;
  float band = chev / u_ringScale - u_ripplePhase;
  float bucketF = floor(band);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
