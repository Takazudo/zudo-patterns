// =============================================================================
//   aurora — shimmering vertical aurora curtains
//   GLSL Animated Patterns epic pgen#2522 (sub pgen#2547)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates; `fbm` provides fbm(); `palette` provides
//   paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates intensity smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_shimmerPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_shimmerPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation) the GPU output mirrors the
//     CPU generate() bucketing exactly (cyclic floor() through the curtain set).
//     fbm() differs slightly across backends (documented DELTA in fbm.glsl) but
//     the bucketing strategy is identical, and the static branch uses a hard
//     floor() pick with no mix().
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in aurora.ts).
//   Uniform list MUST match the return value of buildUniforms() in the .ts.

// Number of curtain bands across the width (curtainCount * granularity).
uniform float u_curtainCount;

// PRE-granularity curtain count — anchors the band phase about the horizontal
// canvas center (Granularity Root Point). At granularity=1 u_curtainCount ==
// u_baseCurtainCount and the recenter term vanishes (identity-at-1).
uniform float u_baseCurtainCount;

// How far fbm warps each curtain horizontally, in band-widths.
uniform float u_waviness;

// Vertical falloff softness — higher = curtains hang lower before fading.
uniform float u_falloff;

// Already-modulated shimmer phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output. The shader contains NO time math.
uniform float u_shimmerPhase;

// Greens / blues / violets pulled from the fg palette — mirrors CURTAIN_INDICES
// in aurora.ts. Index 0 (u_palette[0]) is the dark-sky background.
const int N_CURTAINS = 7;
int curtainIndex(int i) {
  // {5, 6, 3, 2, 4, 1, 7}
  if (i == 0) return 5;
  if (i == 1) return 6;
  if (i == 2) return 3;
  if (i == 3) return 2;
  if (i == 4) return 4;
  if (i == 5) return 1;
  return 7;
}

const float PI = 3.14159265358979323846;

void main() {
  // Pixel-space coordinate after the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // u: 0..1 across width, v: 0 at top, 1 at bottom (GL origin is bottom-left,
  // so flip y to make curtains hang from the top — top-anchored falloff).
  float u = fragCoord.x / u_resolution.x;
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  // Soft vertical falloff: bright near the top, fading toward the bottom.
  float vfall = pow(max(0.0, 1.0 - v), u_falloff);

  // Horizontal drift + shimmer term (both from the host-resolved phase).
  float drift = sin(u_shimmerPhase) * 0.5;
  float shimmer = u_shimmerPhase;

  // Band coordinate across the curtains, anchored about the horizontal canvas
  // center (Granularity Root Point): recenter u by 0.5 before the count scale,
  // then add back 0.5 * u_baseCurtainCount. The recenter term is (granularity−1)-
  // shaped — at granularity=1 band == u * u_curtainCount exactly.
  float band = (u - 0.5) * u_curtainCount + 0.5 * u_baseCurtainCount;

  // fbm warps the band horizontally (curtains wiggle), animated by shimmer.
  float warp = fbm(vec2(band * 0.6 + drift, v * 1.5 + shimmer * 0.15), 5.0) * u_waviness;
  float wband = band + warp + drift;

  // Which curtain this pixel belongs to (cyclic through the curtain set).
  float bucketF = floor(wband);
  float within = wband - bucketF;            // 0..1 within the band
  float edge = sin(within * PI);             // 0 at edges, 1 at centre
  float shimmerMod = 0.65 + 0.35 * sin(shimmer + bucketF * 1.7);
  float intensity = clamp(edge * vfall * shimmerMod, 0.0, 1.0);

  vec3 bg = paletteRGB(0);
  vec3 rgb;

  // §6 u_modActive gate: static output uses a hard floor() curtain pick
  // (mirrors CPU generate()); modulated output may mix() across adjacent
  // curtains for a smoother shimmering blend.
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(N_CURTAINS)));
    bucket = clamp(bucket, 0, N_CURTAINS - 1);
    vec3 curtain = paletteRGB(curtainIndex(bucket));
    rgb = mix(bg, curtain, intensity);
  } else {
    int i0 = int(mod(bucketF, float(N_CURTAINS)));
    int i1 = int(mod(bucketF + 1.0, float(N_CURTAINS)));
    i0 = clamp(i0, 0, N_CURTAINS - 1);
    i1 = clamp(i1, 0, N_CURTAINS - 1);
    vec3 curtain = mix(paletteRGB(curtainIndex(i0)), paletteRGB(curtainIndex(i1)), within);
    rgb = mix(bg, curtain, intensity);
  }

  outColor = vec4(rgb, 1.0);
}
