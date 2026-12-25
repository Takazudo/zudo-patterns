// =============================================================================
//   flame-stitch-pulse-glow — bargello flame-stitch with a pulsing glow (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_pulsePhase already holds the per-frame value (default 0 → static).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output uses the same hard
//   floor() flame-stitch bucketing as the CPU generate(); the glow term is
//   gated to the animated branch only (so static is byte-identical).

// Flame-stitch band height in pixels = bandWidth / granularity (folded host-side).
uniform float u_bandScale;
// Flame-stitch column wavelength in pixels (the zigzag period along x).
uniform float u_columnScale;
// Flame peak height as a fraction of a band (zigzag amplitude in bands).
uniform float u_peak;
// Host-resolved glow pulse offset. Neutral = 0 → static. NO time math.
uniform float u_pulsePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Triangle wave along x lifts the band coordinate to form the flame zigzag.
  float tri = abs(fract(fragCoord.x / u_columnScale) - 0.5) * 2.0;
  float band = fragCoord.y / u_bandScale + tri * u_peak;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly (no glow).
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — same bucket color, breathing brightness glow. The lit
    // band sweeps as u_pulsePhase advances; a cosine gives a smooth pulse.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    float glow = 0.5 + 0.5 * cos(bucketF - u_pulsePhase);
    rgb = paletteRGB(bucket) * (0.55 + 0.45 * glow);
  }

  outColor = vec4(rgb, 1.0);
}
