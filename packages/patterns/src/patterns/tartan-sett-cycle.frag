// =============================================================================
//   tartan-sett-cycle — tartan sett bands cycling through the palette (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_cyclePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_cyclePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same fixed 6-band sett, warp+weft band sum
//   shifted by floor(u_cyclePhase), hard floor() bucketing through PALETTE_SIZE).

// Sett-unit size in pixels = settScale / granularity (folded host-side).
uniform float u_unitScale;
// Host-resolved palette-index shift. Neutral = 0 → static output. NO time math.
uniform float u_cyclePhase;

// Fixed 6-band sett: cumulative thresholds 2,5,6,9,11,12 over a period of 12.
// Returns the band index 0..5 for a sett coordinate.
float settBand(float coord) {
  float p = mod(coord, 12.0);
  float band = 0.0;
  if (p >= 2.0) band = 1.0;
  if (p >= 5.0) band = 2.0;
  if (p >= 6.0) band = 3.0;
  if (p >= 9.0) band = 4.0;
  if (p >= 11.0) band = 5.0;
  return band;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float warpBand = settBand(floor(fragCoord.x / u_unitScale));
  float weftBand = settBand(floor(fragCoord.y / u_unitScale));

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard floor() shift, must match CPU generate() exactly.
    float raw = warpBand + weftBand + floor(u_cyclePhase);
    int bucket = int(mod(raw, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth crossfade between adjacent shifted buckets for a
    // continuous color cycle.
    float base = warpBand + weftBand;
    int i0 = int(mod(base + floor(u_cyclePhase), float(PALETTE_SIZE)));
    int i1 = int(mod(base + floor(u_cyclePhase) + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_cyclePhase));
  }

  outColor = vec4(rgb, 1.0);
}
