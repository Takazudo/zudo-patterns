// =============================================================================
//   moire-shift-grid — two superimposed line grids beating into a shifting moiré
//   Batch 281 — optical-illusions +5 (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_shiftPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_shiftPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same beat coord, same hard floor() bucketing).

// Line period in pixels = baseWidth / granularity (folded host-side).
uniform float u_gridScale;
// Angular offset (radians) between the two superimposed grids — the moiré beat.
uniform float u_skew;
// Host-resolved shift of the second grid. Neutral = 0 → static output. NO time math.
uniform float u_shiftPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Grid A: vertical-ish lines. Grid B: rotated by u_skew and shifted by phase.
  float a = fragCoord.x / u_gridScale;
  float bx = fragCoord.x * cos(u_skew) - fragCoord.y * sin(u_skew);
  float b = bx / u_gridScale + u_shiftPhase;

  // The two grids beat: their summed coordinate forms the moiré band.
  float beat = a + b;
  float bucketF = floor(beat);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(beat));
  }

  outColor = vec4(rgb, 1.0);
}
