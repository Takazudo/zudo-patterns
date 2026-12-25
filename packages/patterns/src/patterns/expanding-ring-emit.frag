// =============================================================================
//   expanding-ring-emit — thin rings emitted and expanding outward (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_emitPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same radius normalization, same hard floor()
//   bucketing, same inner-sliver stroke gate.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   expanding-ring-emit.ts). Uniform list MUST match buildUniforms()'s return.

// Ring slot count across the short half-edge (= ringCount * granularity).
uniform float u_ringScale;

// Already-modulated emit phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at emitPhase=0.
uniform float u_emitPhase;

// Ring stroke thickness as a fraction of band width.
uniform float u_strokeWidth;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;

  float band = r * u_ringScale - u_emitPhase;
  float bucketF = floor(band);
  float frac = band - bucketF;

  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);
  vec3 ring = paletteRGB(bucket);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard stroke edge, must match CPU generate() exactly.
    rgb = (frac < u_strokeWidth) ? ring : bg;
  } else {
    // Animated branch — anti-aliased stroke for a smoother expanding ring.
    float edge = smoothstep(u_strokeWidth, u_strokeWidth - 0.1, frac);
    rgb = mix(bg, ring, edge);
  }

  outColor = vec4(rgb, 1.0);
}
