// =============================================================================
//   plasma — classic sine-sum demoscene plasma (animated)
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2526
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_colorPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_colorPhase already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output pixel-for-pixel. Both paths use the same
//     plasmaField() math and the same hard floor() bucketing — no mix() in the
//     static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in plasma.ts).
//   Uniform list MUST match the return value of buildUniforms() in the .ts.

// Spatial frequency of the plasma field = BASE_FREQ * granularity.
uniform float u_freq;

// Radial-only frequency multiplier (Ripple Scale). Tightens/loosens the
// concentric rings independently of the overall field zoom. Neutral = 1.
uniform float u_ripple;

// Already-modulated global phase offset in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// colorPhase=0. The shader contains NO time math.
uniform float u_colorPhase;

const float PLASMA_TWO_PI = 6.28318530717958647692;

// Sine-sum plasma scalar at normalized coords. Mirrors plasmaField() in
// plasma.ts term-for-term so the static branch byte-matches the CPU output.
// Returns a value normalized to [0, 1].
float plasmaField(vec2 n, float freq, float ripple, float phase) {
  float v = 0.0;
  v += sin(n.x * freq + phase);                            // horizontal wave
  v += sin(n.y * freq * 1.3 + phase * 0.9);                // vertical wave
  v += sin((n.x + n.y) * freq * 0.7 + phase * 1.1);        // diagonal wave (x+y)
  float r = length(n);
  v += sin(r * freq * 1.7 * ripple - phase * 1.3);         // radial ripples
  return (v + 4.0) / 8.0;                                  // [-4,4] -> [0,1]
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  // Normalize so the field is aspect-correct and full-bleed: short edge maps to
  // 1 unit, centered at origin. Mirrors the CPU normalization in generate().
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Accumulate the plasma field (mirrors CPU plasmaField()).
  float field = plasmaField(n, u_freq, u_ripple, u_colorPhase);

  // Cycle the palette with the phase so colors march, then bucket.
  float cycled = field + u_colorPhase / PLASMA_TWO_PI;
  float f = cycled * float(PALETTE_SIZE);
  float bucketF = floor(f);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets for a
  // smoother flowing animation.
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    // mod() can land on PALETTE_SIZE at integer boundaries due to FP rounding;
    // clamp defensively.
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
