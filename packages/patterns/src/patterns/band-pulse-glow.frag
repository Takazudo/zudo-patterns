// =============================================================================
//   band-pulse-glow — vertical bands whose brightness pulses across them (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_pulsePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel — same band index, same brightness wave, same
//   mix toward background. The brightness wave is a per-band cosine of
//   (bandIndex + u_pulsePhase); phase shifts WHICH bands glow, producing a
//   travelling pulse.

// Band period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Spatial frequency of the brightness wave across bands (cycles per band).
uniform float u_pulseFreq;
// Host-resolved pulse offset (band units). Neutral = 0 → static. NO time math.
uniform float u_pulsePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Band coordinate along the stripe normal (vertical bands).
  float band = fragCoord.x / u_stripeScale;
  float bucketF = floor(band);

  // Per-band brightness wave: 0..1 cosine driven by band index + host phase.
  float wave = 0.5 + 0.5 * cos((bucketF * u_pulseFreq + u_pulsePhase) * 6.2831853);

  vec3 bg = paletteRGB(0);
  vec3 base;
  if (u_modActive == 0.0) {
    // Static branch — hard band color cycling through fg palette[1..7].
    int bucket = int(mod(bucketF, float(PALETTE_SIZE - 1)));
    bucket = clamp(bucket + 1, 1, PALETTE_SIZE - 1);
    base = paletteRGB(bucket);
  } else {
    // Animated branch — smooth crossfade between adjacent fg band colors.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE - 1)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE - 1)));
    i0 = clamp(i0 + 1, 1, PALETTE_SIZE - 1);
    i1 = clamp(i1 + 1, 1, PALETTE_SIZE - 1);
    base = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  // Pulse: dimmed bands fade toward the background, bright bands stay saturated.
  vec3 rgb = mix(bg, base, wave);

  outColor = vec4(rgb, 1.0);
}
