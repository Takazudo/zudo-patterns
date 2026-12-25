// =============================================================================
//   marching-stripe-band — diagonal stripes marching sideways (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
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
//   NO TIME MATH — motion comes from host-resolved u_marchPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_marchPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same band coord, same hard floor() bucketing).

// Stripe period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Diagonal tilt of the stripe normal. 0 = vertical stripes.
uniform float u_tilt;
// Host-resolved band offset. Neutral = 0 → static output. NO time math.
uniform float u_marchPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Band coordinate along the stripe normal, plus host-resolved march.
  float band = (fragCoord.x + fragCoord.y * u_tilt) / u_stripeScale + u_marchPhase;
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
