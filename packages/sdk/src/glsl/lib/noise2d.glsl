// =============================================================================
//   2D Simplex noise — GPU twin of packages/sdk/src/noise.ts createNoise2D
// =============================================================================
//
//   The CPU implementation uses a seeded permutation table (Fisher-Yates) +
//   the classic Perlin GRAD3 lookup. On the GPU we replace the permutation
//   table with hash22() (per-cell deterministic gradient), which produces
//   visually-equivalent noise:
//
//     - same range [-1, 1]
//     - same simplex skew/unskew constants (F2, G2)
//     - same falloff radius (0.5)
//     - same final gain (70.0)
//
//   Pixel-equality with CPU is NOT guaranteed (different gradient table)
//   but visual character matches: scale, contrast, and animation feel are
//   indistinguishable in side-by-side rendering. This is the same trade-off
//   IQ's reference simplex shaders make and is acceptable per the task spec.
//
//   Requires hash.glsl to be included before this file.
//
//   API:
//     float simplexNoise2D(vec2 p)  -- returns [-1, 1]
//
// =============================================================================

// Skew constants (same as packages/sdk/src/noise.ts):
//   F2 = 0.5 * (sqrt(3) - 1)
//   G2 = (3 - sqrt(3)) / 6
const float SIMPLEX_F2 = 0.36602540378443865;
const float SIMPLEX_G2 = 0.21132486540518713;

// Per-cell gradient. hash22 returns [0, 1)^2 — remap to [-1, 1)^2 and
// use the raw vector (no normalization). Matches the standard IQ-style
// Shadertoy simplex: the CPU GRAD3 table has vectors with mixed lengths
// (mostly 1, some sqrt(2)); the [-1, 1)^2 hash distribution gives an
// average length of ~sqrt(2/3) and a max of sqrt(2), close enough to the
// CPU distribution that the 70.0 gain (calibrated against GRAD3) keeps
// the output in roughly [-1, 1] without recalibration.
//
// Earlier drafts normalized to unit length, but that compressed the
// output range to roughly [-0.7, 0.7] — visually flatter / quieter noise
// than the CPU baseline. Removing the normalization restores the visual
// match to packages/sdk/src/noise.ts.
vec2 simplexGrad(vec2 cell) {
  return hash22(cell) * 2.0 - 1.0;
}

float simplexNoise2D(vec2 p) {
  // Skew input space to determine the simplex cell.
  float s = (p.x + p.y) * SIMPLEX_F2;
  vec2 i = floor(p + s);
  float t = (i.x + i.y) * SIMPLEX_G2;
  vec2 X0 = i - t;
  vec2 d0 = p - X0;

  // Determine which of the two simplex triangles we're in.
  vec2 i1 = (d0.x > d0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);

  // Offsets to the three simplex corners in (x, y) space.
  vec2 d1 = d0 - i1 + SIMPLEX_G2;
  vec2 d2 = d0 - 1.0 + 2.0 * SIMPLEX_G2;

  // Falloff and contribution from each corner.
  float n0 = 0.0, n1 = 0.0, n2 = 0.0;

  float t0 = 0.5 - dot(d0, d0);
  if (t0 >= 0.0) {
    t0 *= t0;
    n0 = t0 * t0 * dot(simplexGrad(i),            d0);
  }

  float t1 = 0.5 - dot(d1, d1);
  if (t1 >= 0.0) {
    t1 *= t1;
    n1 = t1 * t1 * dot(simplexGrad(i + i1),       d1);
  }

  float t2 = 0.5 - dot(d2, d2);
  if (t2 >= 0.0) {
    t2 *= t2;
    n2 = t2 * t2 * dot(simplexGrad(i + vec2(1.0)), d2);
  }

  // Same gain factor as the CPU implementation; brings the sum to roughly [-1, 1].
  return 70.0 * (n0 + n1 + n2);
}
