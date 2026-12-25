/**
 * 2D Simplex noise implementation.
 * Used by patterns that need continuous noise fields (flow-field, domain-warp, topographic, marble, etc.)
 * Deterministic — uses a seeded permutation table.
 */

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

// Canonical 12-entry simplex gradient set (Stefan Gustavson's reference grad3,
// "Simplex noise demystified") projected onto 2D by dropping the z component.
// The previous table duplicated the 4 diagonal gradients (rows 0-3 repeated as
// rows 8-11), making diagonals twice as likely as axis-aligned directions and
// skewing the field. This is the standard set indexed by `perm % 12`.
const GRAD3: [number, number][] = [
  [1, 1], [-1, 1], [1, -1], [-1, -1],
  [1, 0], [-1, 0], [1, 0], [-1, 0],
  [0, 1], [0, -1], [0, 1], [0, -1],
];

/**
 * Create a 2D simplex noise function from a seeded PRNG.
 * Returns a function (x, y) => [-1, 1].
 */
export function createNoise2D(rand: () => number): (x: number, y: number) => number {
  // Build permutation table from PRNG
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  // Fisher-Yates shuffle
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

  return (x: number, y: number): number => {
    const s = (x + y) * F2;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    const t = (i + j) * G2;
    const X0 = i - t;
    const Y0 = j - t;
    const x0 = x - X0;
    const y0 = y - Y0;

    let i1: number, j1: number;
    if (x0 > y0) { i1 = 1; j1 = 0; }
    else { i1 = 0; j1 = 1; }

    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;

    const ii = i & 255;
    const jj = j & 255;

    let n0 = 0, n1 = 0, n2 = 0;

    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      t0 *= t0;
      const gi0 = perm[ii + perm[jj]] % 12;
      n0 = t0 * t0 * (GRAD3[gi0][0] * x0 + GRAD3[gi0][1] * y0);
    }

    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      t1 *= t1;
      const gi1 = perm[ii + i1 + perm[jj + j1]] % 12;
      n1 = t1 * t1 * (GRAD3[gi1][0] * x1 + GRAD3[gi1][1] * y1);
    }

    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      t2 *= t2;
      const gi2 = perm[ii + 1 + perm[jj + 1]] % 12;
      n2 = t2 * t2 * (GRAD3[gi2][0] * x2 + GRAD3[gi2][1] * y2);
    }

    // Scale to ~[-1, 1]. The empirical 70× constant for 2D simplex can marginally
    // overshoot the documented range (peaks near ±1.06), so clamp to honor the
    // [-1, 1] contract that unclamped callers rely on — e.g. `(n + 1) / 2` remaps
    // and gradient/array index lookups would otherwise go out of range.
    const value = 70 * (n0 + n1 + n2);
    return value < -1 ? -1 : value > 1 ? 1 : value;
  };
}

/**
 * Fractal Brownian Motion: sum multiple octaves of noise for more detail.
 *
 * `octaves` may be **fractional** (e.g. 4.5). The integer part `n = floor(octaves)`
 * contributes `n` full octaves exactly as before; the leftover `frac = octaves - n`
 * (when > 0) adds ONE partial octave whose contribution is weighted by `frac` into
 * BOTH the accumulator (`value`) AND the normalizer (`maxAmplitude`). Weighting both
 * is required: weighting only `value` would leave the normalized result jumping across
 * each integer→fractional boundary (the classic fbm-fractional bug).
 *
 * Integer parity: when `octaves` is an integer, `frac === 0`, the partial term is
 * skipped (guarded on `frac > 0`), and the loop accumulates in the exact same order
 * as the pre-fractional implementation — so the output is byte-identical.
 */
export function fbm(
  noise: (x: number, y: number) => number,
  x: number,
  y: number,
  octaves: number = 4,
  lacunarity: number = 2,
  gain: number = 0.5,
): number {
  let value = 0;
  let amplitude = 1;
  let frequency = 1;
  let maxAmplitude = 0;

  const n = Math.floor(octaves);
  for (let i = 0; i < n; i++) {
    value += noise(x * frequency, y * frequency) * amplitude;
    maxAmplitude += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  const frac = octaves - n;
  if (frac > 0) {
    // Partial octave: weight the next octave's contribution by `frac` into both
    // value and maxAmplitude so the normalized result blends continuously across
    // the integer boundary instead of snapping.
    value += noise(x * frequency, y * frequency) * amplitude * frac;
    maxAmplitude += amplitude * frac;
  }

  return maxAmplitude > 0 ? value / maxAmplitude : 0;
}
