// =============================================================================
//   starfield-warp — hyperspace star streaks warping toward the viewer
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2550
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   `helpers2` provides toPolar(), hash22(), rot2().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_depthPhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_depthPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output. Both paths bin pixels into angular star slots,
//     compute a star depth with the same fract() warp, and pick a palette color
//     with the same hard floor() bucketing — no mix() in the static branch.
//
//   VISUAL:
//     Polar field. Each angular slot hosts one star whose radial depth streams
//     OUTWARD as u_depthPhase advances (fract keeps it seamless). A star paints
//     a radial streak that is brighter and longer toward the canvas edge, tinted
//     by a per-slot palette color over a dark (palette[0]) field.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   starfield-warp.ts). Keep this list in sync with the buildUniforms() return.

// Number of angular star slots after granularity fold (more slots = denser).
uniform float u_slotCount;

// Already-modulated depth phase in [0,1) cycles (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// depthPhase=0. The shader contains NO time math.
uniform float u_depthPhase;

const float SW_TWO_PI = 6.28318530717958647692;

// Self-contained integer slot hash, mirrored byte-for-byte by hashSlot() in
// starfield-warp.ts. We do NOT use the lib hash22 here: its floatBitsToUint
// reinterpretation is awkward to reproduce exactly on the CPU. Instead we run a
// few LCG rounds where EVERY intermediate product stays below 2^24, so float
// arithmetic is exact on both GPU (highp, 24-bit mantissa) and JS doubles.
// State is kept in [0, 4093) (prime modulus) and the multiplier (< 4093) keeps
// each product under 2^24 before the mod. `salt` decorrelates the two channels.
// Seed-independent by design so the static GPU branch byte-matches CPU.
float hashSlot(float slot, float salt) {
  // 4093 is prime; multiplier 3571 < 4093 ⇒ product < 4093*4093 ≈ 1.67e7 < 2^24.
  float s = mod(slot + salt * 131.0, 4093.0);
  s = mod(s * 3571.0 + 113.0, 4093.0);
  s = mod(s * 3571.0 + 113.0, 4093.0);
  s = mod(s * 3571.0 + 113.0, 4093.0);
  return s / 4093.0;
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  // Center-relative coords; normalize radius by half the smaller canvas side so
  // the field fills both landscape (1280×600) and square (400×400) canvases.
  vec2 center = u_resolution * 0.5;
  float norm = 0.5 * min(u_resolution.x, u_resolution.y);
  vec2 rel = (fragCoord - center) / norm;

  // toPolar (helpers2) → (radius, angle); angle in (-PI, PI].
  vec2 polar = toPolar(rel);
  float radius = polar.x;
  // Map angle to [0,1).
  float ang01 = polar.y / SW_TWO_PI + 0.5;

  // Angular slot index for this pixel. Hard floor() bucket — matches CPU.
  // Wrap with mod() so the angle==+PI seam (ang01==1.0) folds back to slot 0
  // instead of producing a phantom out-of-range slot column.
  float slotF = mod(floor(ang01 * u_slotCount), u_slotCount);
  // Per-slot hashes (seed-independent so static GPU byte-matches CPU generate).
  float hDepth = hashSlot(slotF, 1.0);
  float hColor = hashSlot(slotF, 2.0);

  // Star base depth in [0,1); depthPhase streams it outward, fract loops it.
  float starDepth = fract(hDepth + u_depthPhase);

  // Streak: brightness peaks where pixel radius ≈ starDepth, with the streak
  // growing longer toward the edge (width scales with starDepth).
  float streakWidth = 0.04 + 0.20 * starDepth;
  float dr = radius - starDepth;
  float along = 1.0 - clamp(abs(dr) / streakWidth, 0.0, 1.0);
  // Angular sharpness: confine the star to the center of its slot.
  float slotCenter = (slotF + 0.5) / u_slotCount;
  float dAng = abs(ang01 - slotCenter) * u_slotCount; // ~[0,0.5] within slot
  float across = 1.0 - clamp(dAng * 2.0, 0.0, 1.0);
  // Brighter toward the edge (radius grows outward).
  float edgeBoost = clamp(radius, 0.0, 1.0);
  float bright = along * across * edgeBoost;

  // Palette color for this slot: hard floor() bucket into fg colors [1..7].
  float bucketF = floor(hColor * float(PALETTE_SIZE - 1));
  vec3 bg = paletteRGB(0);
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket; must match CPU generate() exactly.
    int idx = int(bucketF) + 1;
    idx = clamp(idx, 1, PALETTE_SIZE - 1);
    vec3 star = paletteRGB(idx);
    rgb = mix(bg, star, bright);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets so the
    // streak tint drifts as the slot color cycles.
    int i0 = clamp(int(bucketF) + 1, 1, PALETTE_SIZE - 1);
    int i1 = clamp(int(bucketF) + 2, 1, PALETTE_SIZE - 1);
    vec3 star = mix(paletteRGB(i0), paletteRGB(i1), fract(hColor * float(PALETTE_SIZE - 1)));
    rgb = mix(bg, star, bright);
  }

  outColor = vec4(rgb, 1.0);
}
