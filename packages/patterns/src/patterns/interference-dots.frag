// =============================================================================
//   interference-dots — moiré dot-grid interference
//   GLSL Animated Patterns epic pgen#2522, Wave 5 / sub pgen#2545
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   the `helpers2` chunk provides rot2(float a) → mat2 (a CW rotation matrix in y-up coords).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_offsetPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_offsetPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   ALGORITHM — dot-grid moiré (distinct from `moire`, which uses LINE grids):
//     Two square dot grids are overlaid. For each grid the fragment is mapped
//     into the grid's local space (rotate + scale), reduced to its position
//     within the nearest cell, and turned into a smooth radial "dot" field
//     (1 at a dot centre, 0 between dots). The two dot fields are MULTIPLIED.
//     Where both grids have a dot, the product is bright; the slightly
//     different scales/rotations make those coincidences drift across the
//     canvas as rosettes and beats. Grid B's rotation and offset are advanced
//     by u_offsetPhase so the beats travel.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output. Both paths bucket the interference product with the same hard
//     floor() into the palette. When u_modActive == 1.0 the GPU may smooth
//     between adjacent palette buckets.

// Grid cell size in pixels after granularity fold (= baseCellSize / granularity).
uniform float u_cellSize;

// Relative scale of grid B vs grid A (grid B cell = u_cellSize * u_scaleRatio).
// A small offset from 1.0 is what produces the slow moiré beat.
uniform float u_scaleRatio;

// Base rotation of grid B relative to grid A, in radians.
uniform float u_angleB;

// Dot radius as a fraction of the cell (0..0.5). Larger = fatter dots.
uniform float u_dotRadius;

// Already-modulated phase (resolveModulatedParams ran host-side). Neutral = 0
// → static output matching CPU generate() at offsetPhase=0. NO time math here.
// Drives both grid B's extra rotation and its translational offset so the
// moiré beats travel.
uniform float u_offsetPhase;

const float TWO_PI = 6.28318530717958647692;

// Smooth radial dot field for a point already mapped into grid-local space,
// where one cell spans [0,1]. Returns ~1 at a cell centre, ~0 between cells.
float dotField(vec2 gp, float dotRadius) {
  // Position within the nearest cell, centred so the dot sits at the middle.
  vec2 cell = fract(gp) - 0.5;
  float d = length(cell);
  // Smooth falloff from the dot centre out to dotRadius.
  return 1.0 - smoothstep(0.0, dotRadius, d);
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Work relative to the canvas centre so the two grids rotate about a shared
  // origin (mirrors the CPU generate()).
  vec2 p = fragCoord - u_resolution * 0.5;

  // ── Grid A: axis-aligned, base cell size ──────────────────────────────────
  vec2 gpA = p / u_cellSize;
  float a = dotField(gpA, u_dotRadius);

  // ── Grid B: rotated + scaled + drifting offset ────────────────────────────
  // The phase advances grid B's rotation (so rosettes spin) and shifts its
  // origin (so beats travel laterally). At u_offsetPhase=0 this reduces to a
  // static rotate+scale → matches CPU generate().
  float angleB = u_angleB + u_offsetPhase * 0.15;
  vec2 rotated = rot2(angleB) * p;
  float cellB = u_cellSize * u_scaleRatio;
  vec2 gpB = rotated / cellB + vec2(u_offsetPhase * 0.2, 0.0);
  float b = dotField(gpB, u_dotRadius);

  // ── Interference: multiply the two dot fields ─────────────────────────────
  // Bright only where BOTH grids have a dot → moiré rosettes/beats.
  float interference = a * b;

  // Map the interference strength across the 8-colour palette. floor() bucketing
  // keeps the static branch byte-stable against the CPU generate().
  float f = interference * float(PALETTE_SIZE);
  float bucketF = floor(f);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(bucketF);
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = clamp(int(bucketF), 0, PALETTE_SIZE - 1);
    int i1 = clamp(int(bucketF) + 1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
