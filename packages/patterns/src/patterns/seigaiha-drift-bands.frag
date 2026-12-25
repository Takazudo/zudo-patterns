// =============================================================================
//   seigaiha-drift-bands — stacked seigaiha arc bands drifting upward (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_driftPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_driftPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same band index, same arc distance, same hard
//   floor() bucketing).

// Band height in pixels = baseBand / granularity (folded host-side).
uniform float u_band;
// Number of concentric arc rings per band.
uniform float u_rings;
// Host-resolved vertical drift, in band-heights. Neutral = 0 → static. NO time math.
uniform float u_driftPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Vertically drifting band coordinate. Each band is a row of seigaiha arcs
  // whose centers sit on the band's lower baseline, spaced by the band height.
  float gy = fragCoord.y / u_band + u_driftPhase;
  float band = floor(gy);

  float colW = u_band;
  float gx = fragCoord.x / colW;
  float col = floor(gx + 0.5);

  float cx = col * colW;
  float cy = band * u_band;

  float dx = fragCoord.x - cx;
  float dy = fragCoord.y - (cy - u_driftPhase * u_band);
  float dist = sqrt(dx * dx + dy * dy) / u_band;

  float ringF = floor(dist * u_rings);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(ringF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    float fcont = dist * u_rings;
    int i0 = int(mod(floor(fcont), float(PALETTE_SIZE)));
    int i1 = int(mod(floor(fcont) + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(fcont));
  }

  outColor = vec4(rgb, 1.0);
}
