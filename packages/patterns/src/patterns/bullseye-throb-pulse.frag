// =============================================================================
//   bullseye-throb-pulse — concentric bullseye whose bands throb (animated)
//   Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() comes from
//   the `transform` chunk.
//
//   Standard uniforms available: u_resolution, u_seed, u_palette[24], v_uv,
//   outColor, u_modActive. u_timeSec exists but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_throbPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same radius normalization, same hard floor()
//   band bucketing, same colorSpan rotation.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   bullseye-throb-pulse.ts). Uniform list MUST match buildUniforms()'s return.

// Bullseye band count across the short half-edge (= bandCount * granularity).
uniform float u_bandScale;

// Already-modulated throb phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at throbPhase=0.
uniform float u_throbPhase;

// How many palette colors the bands rotate through (2..7).
uniform float u_colorSpan;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;

  float band = r * u_bandScale + u_throbPhase;
  float bucketF = floor(band);

  float span = max(1.0, floor(u_colorSpan));
  float ciF = mod(mod(bucketF, span) + span, span) + 1.0;
  int ci = int(mod(ciF, float(PALETTE_SIZE)));
  ci = clamp(ci, 0, PALETTE_SIZE - 1);

  // Next color for the animated cross-fade between adjacent bands.
  float ci2F = mod(mod(bucketF + 1.0, span) + span, span) + 1.0;
  int ci2 = int(mod(ci2F, float(PALETTE_SIZE)));
  ci2 = clamp(ci2, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard band, must match CPU generate() exactly.
    rgb = paletteRGB(ci);
  } else {
    // Animated branch — smooth cross-fade across the band boundary.
    rgb = mix(paletteRGB(ci), paletteRGB(ci2), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
