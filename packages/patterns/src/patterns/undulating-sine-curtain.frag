// =============================================================================
//   undulating-sine-curtain — sine-displaced horizontal bands undulating (animated)
//   Batch 280 — waves-scallops +5 (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_wavePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_wavePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same sine displacement, same band index, same
//   hard floor() bucketing).

// Band height in pixels = baseBand / granularity (folded host-side).
uniform float u_band;
// Sine wavelength along x, in pixels.
uniform float u_wavelen;
// Sine displacement amplitude, in pixels.
uniform float u_amp;
// Host-resolved wave phase, in radians. Neutral = 0 → static. NO time math.
uniform float u_wavePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Vertical position displaced by a horizontally-travelling sine. The phase
  // is host-resolved, so the whole curtain undulates up and down over time.
  float wave = sin(fragCoord.x / u_wavelen * 6.2831853 + u_wavePhase) * u_amp;
  float yDisp = fragCoord.y + wave;

  float bandF = floor(yDisp / u_band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    float fcont = yDisp / u_band;
    int i0 = int(mod(floor(fcont), float(PALETTE_SIZE)));
    int i1 = int(mod(floor(fcont) + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(fcont));
  }

  outColor = vec4(rgb, 1.0);
}
