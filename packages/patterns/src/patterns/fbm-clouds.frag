// =============================================================================
//   fbm-clouds — drifting soft cloud bands from domain-warped fbm
//   GLSL Animated Patterns epic pgen#2522 — sub pgen#2528
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends the standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare them. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_driftPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_driftPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   VISUAL — distinct from domain-warp (high-contrast, double-cascade warp):
//     fbm-clouds is a SINGLE-stage domain warp tuned for soft, low-contrast
//     wispy bands like a hazy sky. The warped fbm density is contrast-
//     compressed toward the midtones, then mapped to a SMOOTH palette ramp
//     (continuous mix between adjacent palette colors) so the result reads as
//     gentle gradient cloud layers, never hard stripes. driftPhase translates
//     the fbm sample domain, scrolling the clouds.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output. Both paths use the SAME continuous palette ramp
//     (floor + fract mix) — this is byte-stable because the interpolation math is
//     identical on both backends (within the documented noise-gradient delta;
//     simplexNoise2D uses a hash22 gradient vs CPU GRAD3). The static branch and
//     the CPU generate() share one ramp; the modulated branch only layers a faint
//     extra haze octave for smoother drift.

// Cloud feature scale in noise space (= baseScale * granularity). Higher
// granularity → finer cloud detail (smaller wisps).
uniform float u_cloudScale;

// PRE-granularity cloud scale — anchors the granularity zoom about the canvas
// center (Granularity Root Point). At granularity=1 u_cloudScale ==
// u_baseCloudScale and the recenter term vanishes (identity-at-1).
uniform float u_baseCloudScale;

// Domain-warp strength — how far the first fbm displaces the cloud sample
// coordinate. Single stage (domain-warp uses two), kept gentle for soft bands.
uniform float u_warpStrength;

// FBM octave count (float — the runtime binds every JS number via uniform1f).
uniform float u_octaves;

// Already-modulated drift phase (resolveModulatedParams ran host-side). Neutral
// = 0 → static output matching CPU generate() at driftPhase=0. Scrolls the fbm
// domain. NO time math here.
uniform float u_driftPhase;

const int CLOUD_PALETTE_LEN = 8;

void main() {
  // Pixel-space coordinate after the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // CPU mirror — sample point in noise space. Divide by resolution height so the
  // cloud scale is aspect-stable (same wisp size at 1280x600 and 400x400),
  // guarding the pgen#1467 empty-canvas-at-some-aspect class of bug. Anchored about
  // the canvas center (Granularity Root Point): recenter fragCoord by c before the
  // scale, then add back c * u_baseCloudScale. Recenter term is (granularity−1)-
  // shaped — at granularity=1 p == (fragCoord/u_resolution.y)*u_cloudScale exactly.
  vec2 c = u_resolution * 0.5;
  vec2 p = ((fragCoord - c) / u_resolution.y) * u_cloudScale + (c / u_resolution.y) * u_baseCloudScale;

  // Seed offset — shifts the whole field so distinct u_seed values give
  // distinct skies (same coupling constants as domain-warp.frag).
  p += vec2(u_seed * 1234.5, u_seed * 5678.9);

  // Drift — scroll the sample domain. A diagonal drift vector reads as clouds
  // sliding across the sky. driftPhase is host-modulated; 0 = static.
  vec2 drift = vec2(u_driftPhase * 0.6, u_driftPhase * 0.35);
  p += drift;

  int octaves = int(u_octaves);

  // ── Single-stage domain warp ───────────────────────────────────────────────
  // One fbm pair displaces the sample coordinate (domain-warp uses two cascaded
  // stages — keeping it to one is what makes these bands soft, not turbulent).
  float wx = fbm(p + vec2(0.0, 0.0), octaves);
  float wy = fbm(p + vec2(3.7, 1.9), octaves);
  vec2 warped = p + u_warpStrength * vec2(wx, wy);

  // Cloud density from the warped field.
  float density = fbm(warped, octaves);

  // Map [-1,1] → [0,1], then contrast-COMPRESS toward the midtone (0.5). This is
  // the key "hazy sky" move — it pulls extremes inward so the palette ramp only
  // ever traverses gentle, low-contrast gradients instead of saturated bands.
  float t = clamp((density + 1.0) * 0.5, 0.0, 1.0);
  t = mix(0.5, t, 0.55);            // compress contrast (0.55 = soft)
  t = smoothstep(0.0, 1.0, t);      // ease the ramp for wispy falloff

  // ── Smooth palette ramp ──────────────────────────────────────────────────
  // Continuous traversal of the 8-color palette. Unlike domain-warp's hard
  // floor() buckets, fbm-clouds always interpolates between adjacent colors so
  // the result is a soft gradient. CPU generate() uses the identical ramp, so
  // the u_modActive==0.0 static branch matches it.
  float f = t * float(CLOUD_PALETTE_LEN - 1);
  float baseF = floor(f);
  int i0 = clamp(int(baseF), 0, CLOUD_PALETTE_LEN - 1);
  int i1 = clamp(i0 + 1, 0, CLOUD_PALETTE_LEN - 1);
  vec3 rampRgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — the plain smooth ramp. Matches CPU generate() exactly
    // (same floor + fract + mix math).
    rgb = rampRgb;
  } else {
    // Animated branch — layer one faint extra haze octave that drifts with the
    // clouds, softening the moving gradient. Does not exist in the static path,
    // so the static byte-match with CPU is preserved.
    float haze = fbm(warped * 2.0 + drift, octaves);
    float hazeT = clamp((haze + 1.0) * 0.5, 0.0, 1.0);
    rgb = mix(rampRgb, mix(rampRgb, paletteRGB(0), 0.15), hazeT);
  }

  outColor = vec4(rgb, 1.0);
}
