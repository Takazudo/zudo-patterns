// =============================================================================
//   cellular-pulse — pulsing Worley distance rings (bioluminescent throb)
//   GLSL Animated Patterns epic pgen#2522, Wave 3 / pgen#2533
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates; the `helpers2` chunk (W1a/pgen#2523) provides
//   voronoiF1F2() (Worley F1/F2 + cell hash).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive (0.0/1.0 — gates the static byte-match branch)
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_pulsePhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms,
//     so u_pulsePhase already holds the per-frame value. Never reference
//     u_timeSec for motion.
//
//   VISUAL:
//     A Worley F1 distance field is sampled per pixel. Inside each cell the F1
//     distance is rendered as concentric brightness bands. Each cell pulses on
//     a travelling wave: its pulse phase is offset by the cell hash AND the
//     cell position, so brightness throbs across the field like bioluminescence.
//     u_pulsePhase scrolls that wave across the cells. Dark base, bright palette
//     pulses.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output. Both paths use the same Worley field, the same
//     pulse formula, and the same hard floor() band bucketing — no mix() in the
//     static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   cellular-pulse.ts). Listed in the same order as buildUniforms() returns.

// Worley cell density — cells across the shorter screen axis (granularity folded
// in JS-side: u_cellScale = baseCellScale * granularity). Higher = more cells.
uniform float u_cellScale;

// Pre-granularity cell scale (u_cellScale BEFORE * granularity). Used ONLY to
// anchor the granularity zoom about the canvas center — see the "Granularity
// Root Point" block in main(). At granularity=1, u_cellScale == u_baseCellScale
// and the recenter term vanishes (identity-at-1, byte-matches CPU generate()).
uniform float u_baseCellScale;

// Number of concentric brightness bands inside each cell's F1 distance field.
uniform float u_ringCount;

// Spatial frequency of the travelling pulse wave across the cell lattice.
uniform float u_waveScale;

// Already-modulated pulse phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// pulsePhase=0. The shader contains NO time math.
uniform float u_pulsePhase;

const float CP_TWO_PI = 6.28318530717958647692;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use it instead of
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  // Normalise by the shorter axis so cells stay square at any aspect ratio
  // (guards the pgen#1467 empty-canvas class of bug at 1280x600 AND 400x400).
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Granularity folds into u_cellScale. Naively `wp = uv * u_cellScale` pins
  // wp=0 to the top-left corner, so growing granularity zooms the field out of
  // the corner. Anchor the scale about the canvas center instead: recenter uv by
  // c, scale, then add back c * u_baseCellScale. The recenter term is
  // (granularity−1)-shaped — at granularity=1, u_cellScale == u_baseCellScale and
  // wp == uv * u_cellScale exactly (identity-at-1, byte-matches CPU generate()).
  // MUST mirror centeredCoord() in generators/_setup.ts float-for-float so the
  // u_modActive==0.0 static branch byte-matches the CPU twin.
  vec2 c = (0.5 * u_resolution) / minDim;          // canvas-center in uv space
  // Worley lattice coordinate. The field is intentionally seed-INDEPENDENT on
  // BOTH paths (u_seed is omitted here too) so the CPU generate() static output
  // is byte-matchable against this u_modActive==0.0 branch — the CPU twin
  // mirrors the iqint1/hash21/hash22/voronoiF1F2 lib exactly. (Same precedent as
  // curl-flow: host u_seed has no CPU equal, so neither path uses it.)
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  // F1 distance, F2 distance, and a [0,1) hash of the nearest (F1) cell.
  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;        // nearest feature distance
  float cellHash = w.z;  // per-cell random in [0,1)

  // Identify the integer cell so the travelling wave can be offset by position.
  vec2 cellId = floor(wp);

  // Travelling pulse wave: a cell's pulse argument is offset by its position
  // (dotted into a fixed direction) and its own hash. u_pulsePhase scrolls the
  // wave across the lattice. Brightness peaks when wave() is near 1.
  float wavePos = dot(cellId, vec2(0.7, 0.3)) * u_waveScale;
  float pulseArg = u_pulsePhase + wavePos + cellHash * CP_TWO_PI;
  // [0,1] pulse envelope for this cell.
  float pulse = 0.5 + 0.5 * sin(pulseArg);

  // Concentric brightness bands from the F1 distance field. ringValue cycles
  // 0..1 across each ring; floor() buckets it into discrete bands.
  float ringValue = f1 * u_ringCount;
  float bandF = floor(ringValue);

  // Palette: index 0 is the dark base; 1..7 are the bright pulse colors. Pick a
  // bright color per cell from its hash so neighbouring cells differ.
  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard band bucketing, must match CPU generate() exactly.
    // Alternating bands toggle on/off; the cell pulse scales the bright color.
    float band = mod(bandF, 2.0);                 // 0 or 1 — ring on/off
    float bandLit = (band < 0.5) ? 1.0 : 0.4;     // inner vs outer ring level
    float litLevel = pulse * bandLit;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — smooth ring falloff for a glowing throb. fract() softens
    // the band edges; the pulse envelope drives brightness over time.
    float ringSoft = 0.5 + 0.5 * cos(ringValue * CP_TWO_PI);
    float litLevel = pulse * ringSoft;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
