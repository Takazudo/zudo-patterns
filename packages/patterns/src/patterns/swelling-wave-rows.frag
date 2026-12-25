// =============================================================================
//   swelling-wave-rows — rows of sine crests that swell and subside (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_swellPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_swellPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same crest line, same contour index, same hard
//   floor() bucketing).

// Row height in pixels = baseRow / granularity (folded host-side).
uniform float u_row;
// Sine wavelength along x, in pixels.
uniform float u_wavelen;
// Base crest amplitude, in pixels.
uniform float u_amp;
// Contour band height within a row, in pixels.
uniform float u_contour;
// Host-resolved swell factor (amplitude scale = 1 + swell). Neutral = 0 → static.
uniform float u_swellPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Which row band this pixel falls in, and the row's center baseline.
  float rowIdx = floor(fragCoord.y / u_row);
  float rowCenter = (rowIdx + 0.5) * u_row;

  // Crest line for this row — a sine whose amplitude swells with the host phase.
  float amp = u_amp * (1.0 + u_swellPhase);
  float crest = rowCenter + amp * sin(fragCoord.x / u_wavelen * 6.2831853);

  // Signed distance below the crest, bucketed into contour bands.
  float contourF = floor((fragCoord.y - crest) / u_contour);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(contourF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    float fcont = (fragCoord.y - crest) / u_contour;
    int i0 = int(mod(floor(fcont), float(PALETTE_SIZE)));
    int i1 = int(mod(floor(fcont) + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(fcont));
  }

  outColor = vec4(rgb, 1.0);
}
