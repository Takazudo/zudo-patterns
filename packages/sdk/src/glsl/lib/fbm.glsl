// =============================================================================
//   Fractal Brownian Motion (FBM) — GPU twin of packages/sdk/src/noise.ts fbm()
// =============================================================================
//
//   Same defaults as the CPU implementation:
//     - lacunarity = 2.0
//     - gain (persistence) = 0.5
//     - octaves passed in (4 is the typical default)
//     - normalized by sum of amplitudes so output stays in roughly [-1, 1]
//
//   Requires noise2d.glsl (and therefore hash.glsl) included before this file.
//
//   API (GLSL has no default parameters, so we expose multiple arities, and
//   both an int and a fractional float octave count):
//     float fbm(vec2 p, float octaves)
//         -- FRACTIONAL octaves; lacunarity 2.0, gain 0.5
//     float fbm(vec2 p, float octaves, float lacunarity, float gain)
//         -- FRACTIONAL octaves; full control
//     float fbm(vec2 p, int octaves)
//     float fbm(vec2 p, int octaves, float lacunarity, float gain)
//         -- legacy int arities; delegate to the float versions (see parity note)
//
//   octaves is bounded by FBM_MAX_OCTAVES because GLSL ES 3.0 requires the
//   loop bound to be a constant; the inner condition lets shaders pass any
//   smaller octave count at runtime.
//
//   ---------------------------------------------------------------------------
//   Fractional octaves (CPU twin: packages/sdk/src/noise.ts fbm()):
//
//   A fractional `octaves` (e.g. 4.5) lets modulating the octave count sweep
//   smoothly across integer boundaries instead of stepping. The integer part
//   `n = floor(octaves)` contributes `n` full octaves; the leftover
//   `frac = octaves - n` (when > 0) adds ONE partial octave weighted by `frac`
//   into BOTH the accumulator (value) AND the normalizer (maxAmplitude). Both
//   must be weighted — weighting only `value` makes the normalized result jump
//   at each integer boundary.
//
//   Integer parity / GPU↔CPU parity argument:
//     * The legacy `int` overloads delegate via `float(octaves)`, an
//       integer-valued float, so `frac == 0.0`, the partial term is skipped,
//       and the full-octave loop runs exactly `floor(octaves) == octaves`
//       times — algebraically identical accumulation to the old int loop.
//     * This file is the algebraic mirror of the CPU fbm(): same loop body,
//       same `floor`/`frac` split, same "weight value AND maxAmplitude by
//       frac" partial term, same `maxAmplitude > 0 ? value/maxAmplitude : 0`
//       normalization. CPU/GPU pixel-equality is NOT guaranteed (DELTA #1 —
//       simplexNoise2D uses a hash22 gradient vs CPU's GRAD3 perm table), but
//       the integer→fractional transition is continuous on BOTH backends
//       because the normalization math is identical.
// =============================================================================

const int FBM_MAX_OCTAVES = 16;

float fbm(vec2 p, float octaves, float lacunarity, float gain) {
  float value = 0.0;
  float amplitude = 1.0;
  float frequency = 1.0;
  float maxAmplitude = 0.0;

  // GLSL ES 3.0 forbids a non-constant loop bound, so we loop the fixed
  // FBM_MAX_OCTAVES and cut off at the integer octave count at runtime.
  float n = floor(octaves);
  for (int i = 0; i < FBM_MAX_OCTAVES; i++) {
    if (float(i) >= n) break;
    value        += simplexNoise2D(p * frequency) * amplitude;
    maxAmplitude += amplitude;
    amplitude    *= gain;
    frequency    *= lacunarity;
  }

  // Partial octave, weighted by frac into BOTH value and maxAmplitude.
  float frac = octaves - n;
  if (frac > 0.0) {
    value        += simplexNoise2D(p * frequency) * amplitude * frac;
    maxAmplitude += amplitude * frac;
  }

  // Defensive: maxAmplitude is always > 0 for octaves >= 1, but if a caller
  // passes 0 octaves we return 0 instead of dividing by zero.
  return maxAmplitude > 0.0 ? value / maxAmplitude : 0.0;
}

float fbm(vec2 p, float octaves) {
  return fbm(p, octaves, 2.0, 0.5);
}

// Legacy int arities — delegate to the float versions with an integer-valued
// float so frac == 0.0 and the math is byte-identical to the old int loop.
float fbm(vec2 p, int octaves, float lacunarity, float gain) {
  return fbm(p, float(octaves), lacunarity, gain);
}

float fbm(vec2 p, int octaves) {
  return fbm(p, float(octaves), 2.0, 0.5);
}
