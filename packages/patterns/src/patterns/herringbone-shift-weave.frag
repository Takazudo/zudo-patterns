// =============================================================================
//   herringbone-shift-weave — herringbone weave with a shifting diagonal (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_weavePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_weavePhase already holds the per-frame value (default 0 → static).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same herringbone fold, same hard floor()).

// Herringbone brick size in pixels = brickSize / granularity (folded host-side).
uniform float u_brickScale;
// Diagonal stripe period within each brick, in pixels.
uniform float u_weaveScale;
// Host-resolved diagonal offset. Neutral = 0 → static. NO time math.
uniform float u_weavePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Herringbone cell index: alternate the diagonal direction per checker cell.
  vec2 cell = floor(fragCoord / u_brickScale);
  float parity = mod(cell.x + cell.y, 2.0);   // 0 or 1
  float dir = (parity < 0.5) ? 1.0 : -1.0;    // diagonal slants flip per cell

  // Diagonal weave coordinate, shifted by the host-resolved phase.
  float diag = (fragCoord.x + dir * fragCoord.y) / u_weaveScale + u_weavePhase;
  float bucketF = floor(diag);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(diag));
  }

  outColor = vec4(rgb, 1.0);
}
