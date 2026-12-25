// =============================================================================
//   plaid-thread-drift — woven plaid threads drifting diagonally (animated)
//   Batch 278 — checks-plaids +5 (animated)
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
//   generate() pixel-for-pixel (warp+weft summed band, hard floor() bucketing,
//   cyclic mod through PALETTE_SIZE).

// Thread period in pixels = threadWidth / granularity (folded host-side).
uniform float u_threadScale;
// Host-resolved diagonal drift offset. Neutral = 0 → static output. NO time math.
uniform float u_driftPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Warp at base period, weft at 1.5× period; both drift by driftPhase.
  float warp = floor(fragCoord.x / u_threadScale + u_driftPhase);
  float weft = floor(fragCoord.y / (u_threadScale * 1.5) + u_driftPhase);
  float bandF = warp + weft;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent bands for a flowing weave.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    float warpFrac = fract(fragCoord.x / u_threadScale + u_driftPhase);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), warpFrac);
  }

  outColor = vec4(rgb, 1.0);
}
