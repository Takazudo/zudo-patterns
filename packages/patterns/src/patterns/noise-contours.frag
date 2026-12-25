// =============================================================================
//   noise-contours — animated iso-contour lines of an fbm height field
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2529
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates. `fbm`/`simplexNoise2D` come from the fbm/noise2d
//   chunks; paletteRGB / PALETTE_SIZE from the palette chunk.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_thresholdPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_thresholdPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU uses the SAME hard line threshold and the
//     SAME floor()-based level-index → palette bucketing as CPU generate(), so
//     the static branch matches the CPU static-fallback strategy. The
//     simplex-noise gradient differs from the CPU permutation table (lib DELTA
//     #1), so per-pixel equality is not guaranteed, but the branch/bucketing
//     strategy is identical per the authoring contract.

// Spatial frequency of the height field (BASE_NOISE_SCALE * granularity).
uniform float u_noiseScale;
// PRE-granularity scale (BASE_NOISE_SCALE) — anchors the granularity zoom about
// the canvas center (Granularity Root Point). At granularity=1 u_noiseScale ==
// u_baseNoiseScale and the recenter term vanishes (identity-at-1).
uniform float u_baseNoiseScale;
// Number of evenly-spaced iso-levels the field is sliced into.
uniform float u_contourLevels;
// Half-width of a contour line as a fraction of one level band ([0,1] fract).
uniform float u_lineHalfWidth;
// fbm octave count (medium ALU cost).
uniform float u_octaves;
// Already-modulated level-sweep phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at thresholdPhase=0.
uniform float u_thresholdPhase;

const float TWO_PI = 6.28318530717958647692;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after the layer's pattern-param transform (translate/rotate/skew/crop).
  vec2 fragCoord = patternFragCoord();

  // Sample coordinate anchored about the canvas center (Granularity Root Point):
  // recenter fragCoord by c before the scale, then add back c * u_baseNoiseScale
  // (≡ fragCoord*u_noiseScale at granularity=1). Mirrors the CPU twin. u_seed is
  // mixed in after so each seed gives a distinct field (CPU uses the seeded noise).
  vec2 c = u_resolution * 0.5;
  vec2 p = (fragCoord - c) * u_noiseScale + c * u_baseNoiseScale + vec2(u_seed * 137.13, u_seed * 71.97);

  // Height field in roughly [0,1] — same normalization as CPU generate().
  float h = fbm(p, u_octaves) * 0.5 + 0.5;

  // Project onto the level axis. One full LFO cycle (±2π) sweeps ±1 level band.
  float phaseShift = u_thresholdPhase / TWO_PI;
  float f = h * u_contourLevels + phaseShift;

  // Distance to the nearest iso-line (level boundary at integer f).
  float frac = f - floor(f);
  float distToLine = min(frac, 1.0 - frac);

  // Level index → foreground palette bucket (palette[1..7]). Matches CPU:
  // bucket = ((levelIdx % 7) + 7) % 7 + 1.
  float levelIdx = floor(f);
  int bucket = int(mod(mod(levelIdx, 7.0) + 7.0, 7.0)) + 1;
  bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
  vec3 lineColor = paletteRGB(bucket);
  vec3 bg = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard line threshold, must match CPU generate() strategy.
    rgb = (distToLine < u_lineHalfWidth) ? lineColor : bg;
  } else {
    // Animated branch — crisp anti-aliased line via fwidth(). fwidth gives the
    // per-pixel rate of change of distToLine, so the line stays ~1px wide
    // regardless of field steepness. Smooths the line edges for clean motion.
    float aa = fwidth(distToLine) * 1.5 + 1e-5;
    float alpha = 1.0 - smoothstep(u_lineHalfWidth - aa, u_lineHalfWidth + aa, distToLine);
    rgb = mix(bg, lineColor, alpha);
  }

  outColor = vec4(rgb, 1.0);
}
