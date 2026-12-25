// =============================================================================
//   turbulence-smoke — rising wispy smoke plumes (ridged turbulent fbm)
//   GLSL Animated Patterns epic pgen#2522, Wave 2 / sub pgen#2530
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() used
//   in void main() below.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_scrollPhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_scrollPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   VISUAL: ridged turbulence — sum of abs()-folded simplex octaves (sharp
//     creases instead of smooth lobes) sampled in a y-stretched domain so the
//     turbulent structures read as vertical, rising plumes. An upward bias makes
//     density fall off with height (dense base, thin wisps up top). u_scrollPhase
//     scrolls the sampling field upward (we SUBTRACT it from the y coordinate),
//     so the smoke rises and curls as the phase advances.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output uses the
//     same hard floor() palette bucketing as the CPU generate() (no mix()),
//     keeping the static branch byte-stable per §6. Exact pixel-equality across
//     backends is not guaranteed (the GPU simplex hash differs from the CPU
//     gradient table, DELTA #1 in lib/fbm.glsl) but the bucketing strategy
//     matches. When u_modActive == 1.0 the shader mixes adjacent buckets for a
//     smoother smoky gradient.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   turbulence-smoke.ts). Uniform list MUST match buildUniforms()'s return.

// Spatial frequency of the turbulence field after granularity fold
// (= baseNoiseScale * granularity). Higher → finer, more numerous wisps.
uniform float u_noiseScale;

// PRE-granularity noise scale — anchors the granularity zoom about the canvas
// center (Granularity Root Point). At granularity=1 u_noiseScale ==
// u_baseNoiseScale and the recenter term vanishes (identity-at-1).
uniform float u_baseNoiseScale;

// Number of ridged-turbulence octaves (integer-valued float).
uniform float u_octaves;

// Vertical stretch of the sampling domain — values > 1 squash the field
// vertically so structures elongate into rising columns.
uniform float u_verticalStretch;

// Strength of the upward density bias (how strongly smoke thins with height).
uniform float u_riseBias;

// Already-modulated upward scroll phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output. SUBTRACTED from the y sample coord so the field
// scrolls upward (smoke rises). The shader contains NO time math.
uniform float u_scrollPhase;

const int TS_MAX_OCTAVES = 16;

// Ridged turbulence: sum of abs()-folded simplex octaves, normalized to ~[0,1].
// abs() folds each octave so zero-crossings become sharp valleys → the wispy,
// creased look characteristic of smoke. Mirrors the CPU ridgedTurbulence().
float ridgedTurbulence(vec2 p, float octaves) {
  float value = 0.0;
  float amplitude = 1.0;
  float frequency = 1.0;
  float maxAmplitude = 0.0;

  float n = floor(octaves);
  for (int i = 0; i < TS_MAX_OCTAVES; i++) {
    if (float(i) >= n) break;
    // abs() of signed simplex noise → ridged (folded) octave in [0, 1].
    value        += abs(simplexNoise2D(p * frequency)) * amplitude;
    maxAmplitude += amplitude;
    amplitude    *= 0.5;   // gain
    frequency    *= 2.0;   // lacunarity
  }
  return maxAmplitude > 0.0 ? value / maxAmplitude : 0.0;
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform (translate/rotate/
  // skew/crop). Use this rather than v_uv * u_resolution for correct
  // transform support.
  vec2 fragCoord = patternFragCoord();

  // Normalized vertical position in [0,1] (0 = bottom, 1 = top per GL origin).
  float heightFrac = clamp(fragCoord.y / u_resolution.y, 0.0, 1.0);

  // Sampling coordinate. Stretch y so turbulence elongates into columns, and
  // scroll the field UPWARD by subtracting u_scrollPhase from y so smoke rises
  // as the phase advances. Seed offset decorrelates per-slug fields. Anchored
  // about the canvas center (Granularity Root Point): recenter fragCoord by c
  // before the scale, then add back c * u_baseNoiseScale (per-axis, the y axis
  // carrying verticalStretch). Recenter term is (granularity−1)-shaped — at
  // granularity=1 this matches the un-anchored sample exactly.
  vec2 c = u_resolution * 0.5;
  vec2 sp = vec2(
    (fragCoord.x - c.x) * u_noiseScale + c.x * u_baseNoiseScale + u_seed * 19.7,
    (fragCoord.y - c.y - u_scrollPhase) * u_noiseScale * u_verticalStretch + c.y * u_baseNoiseScale * u_verticalStretch + u_seed * 7.3
  );

  // Ridged turbulence density in ~[0,1].
  float turb = ridgedTurbulence(sp, u_octaves);

  // Upward density bias: smoke is dense near the base and thins toward the top.
  // (1 - heightFrac) → 1 at bottom, 0 at top; riseBias shapes the falloff.
  float density = turb * mix(1.0, 1.0 - heightFrac, clamp(u_riseBias, 0.0, 1.0));

  // Map density [0,1] onto the palette: index 0 (dark base) → index 7 (light
  // wisps). Hard floor() bucketing for the static branch (byte-stable vs CPU).
  float f = clamp(density, 0.0, 0.999999) * float(PALETTE_SIZE);
  float bucketF = floor(f);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output mixes adjacent palette buckets for a smoother smoky
  // gradient.
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, mirrors CPU generate() bucketing.
    int bucket = int(bucketF);
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(bucketF);
    int i1 = i0 + 1;
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
