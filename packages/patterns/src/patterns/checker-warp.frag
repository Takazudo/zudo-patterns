// =============================================================================
//   checker-warp — warped checkerboard rippling like fabric in a breeze
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2538
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — NOT consumed here,
//   listed for reference): u_resolution, u_seed, u_palette[24], v_uv, outColor,
//   u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_warpPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_warpPhase already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output. Both paths apply the same warp() and take the
//     parity of floor(wx)+floor(wy) with a HARD checker test (no anti-alias) so
//     the static frame is byte-stable. When u_modActive == 1.0 the shader uses
//     an anti-aliased edge for crisp, smooth squares while the warp travels.

// Checker cell size in pixels after granularity fold (= BASE_CELL / granularity).
// The grid-phase centering offset in main() uses only u_cellSize; no separate
// base-scale uniform is needed for grid-loop centering.
uniform float u_cellSize;

// Warp amplitude — how far the domain is pushed (in cell fractions).
uniform float u_warpAmount;

// Warp frequency — spatial density of the sine ripples.
uniform float u_warpFreq;

// Already-modulated warp phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at warpPhase=0. The
// shader contains NO time math.
uniform float u_warpPhase;

// Domain warp — MUST match the CPU warp() in checker-warp.ts exactly.
// Two crossed sine waves give the bulging, woven ripple; the phase travels
// the distortion across the field.
vec2 warp(vec2 p, float amount, float freq, float phase) {
  float wx = sin(p.y * freq + phase) + 0.5 * sin(p.y * freq * 2.0 - phase * 1.3);
  float wy = sin(p.x * freq - phase) + 0.5 * sin(p.x * freq * 2.0 + phase * 1.3);
  return p + vec2(wx, wy) * amount;
}

void main() {
  // patternFragCoord() returns pixel-space coordinates after applying the
  // layer's pattern-param transform (translate/rotate/skew/crop).
  vec2 fragCoord = patternFragCoord();

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Naively `p = fragCoord / u_cellSize` pins the grid origin to the top-left
  // corner. Anchor the grid so the nearest cell boundary to the canvas center
  // lands on it: compute the grid-phase offset o and apply it before dividing.
  // At granularity=1, u_cellSize==u_baseCellSize; both render(default) and
  // render({granularity:1}) use the same cell size → same o (identity-at-1).
  // MUST mirror centeredGridOrigin() in generators/_setup.ts.
  vec2 c = u_resolution * 0.5;                              // canvas center in px
  vec2 o = c - round(c / u_cellSize) * u_cellSize;          // grid-phase offset

  // Coordinate in cell units (mirrors CPU: px = (x+ox) / cellSize).
  vec2 p = (fragCoord + o) / u_cellSize;

  // Apply the same domain warp as the CPU path.
  vec2 w = warp(p, u_warpAmount, u_warpFreq, u_warpPhase);

  vec3 tone0 = paletteRGB(0);
  vec3 tone1 = paletteRGB(1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard checker parity, byte-matches CPU generate().
    // parity = (floor(w.x) + floor(w.y)) & 1.
    float parity = mod(floor(w.x) + floor(w.y), 2.0);
    rgb = (parity < 0.5) ? tone0 : tone1;
  } else {
    // Animated branch — SAME checker as the static branch (parity of
    // floor(w.x)+floor(w.y)), just anti-aliased so the squares stay crisp while
    // the warp travels. Toggling u_modActive must NOT change the checker scale
    // or phase — only add edge smoothing.
    vec2 fw = fwidth(w) + 1e-4;                     // per-pixel footprint of w
    // Per-axis "even band" indicator. mod(w,2) is in [0,2); abs(mod-1) is a
    // triangle that is 1 at the center of an even-floor band and 0 at the center
    // of an odd-floor band, crossing 0.5 exactly at the cell boundaries.
    float pa = abs(mod(w.x, 2.0) - 1.0);
    float pb = abs(mod(w.y, 2.0) - 1.0);
    // Anti-aliased threshold at 0.5 (the cell boundary), transition width scaled
    // by the local stretch so edges stay one-pixel-crisp at any zoom/warp.
    float a = smoothstep(0.5 - fw.x, 0.5 + fw.x, pa); // ~1 when floor(w.x) even
    float b = smoothstep(0.5 - fw.y, 0.5 + fw.y, pb); // ~1 when floor(w.y) even
    // Continuous XOR: a + b - 2ab. With a,b in {0,1} this equals
    // mod(floor(w.x)+floor(w.y),2.0) — IDENTICAL checker to the static branch;
    // the smoothing in a,b only anti-aliases the edges.
    float checker = a + b - 2.0 * a * b;            // 0 → parity 0, 1 → parity 1

    // Static branch: parity 0 → tone0, parity 1 → tone1. Match it.
    rgb = mix(tone0, tone1, checker);
  }

  outColor = vec4(rgb, 1.0);
}
