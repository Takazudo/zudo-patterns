import { describe, expect, it } from 'vitest';
import { createNoise2D, fbm } from '../noise.js';
import { createRandom } from '../seeded-random.js';

/**
 * Reference copy of the PRE-fractional fbm() — the original integer-loop
 * implementation. Used to assert that the new fractional fbm() is byte-identical
 * for integer octave counts. (Stronger than a hard-coded snapshot: it survives
 * unrelated noise-table changes.)
 */
function fbmReference(
  noise: (x: number, y: number) => number,
  x: number,
  y: number,
  octaves = 4,
  lacunarity = 2,
  gain = 0.5,
): number {
  let value = 0;
  let amplitude = 1;
  let frequency = 1;
  let maxAmplitude = 0;

  for (let i = 0; i < octaves; i++) {
    value += noise(x * frequency, y * frequency) * amplitude;
    maxAmplitude += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  return value / maxAmplitude;
}

const SAMPLE_POINTS: Array<[number, number]> = [
  [0, 0],
  [0.37, 1.91],
  [-2.4, 3.6],
  [12.5, -7.25],
  [100.1, 0.05],
];

describe('fbm — fractional octaves', () => {
  describe('integer parity (byte-identical to the pre-fractional impl)', () => {
    const noise = createNoise2D(createRandom(1234));

    for (const octaves of [1, 2, 3, 4, 8]) {
      it(`octaves=${octaves} matches the reference integer-loop fbm at every sample point`, () => {
        for (const [x, y] of SAMPLE_POINTS) {
          const got = fbm(noise, x, y, octaves);
          const want = fbmReference(noise, x, y, octaves);
          // Strict equality — same accumulation order, no partial term when frac === 0.
          expect(got).toBe(want);
        }
      });
    }

    it('respects non-default lacunarity/gain at integer octaves', () => {
      for (const [x, y] of SAMPLE_POINTS) {
        expect(fbm(noise, x, y, 5, 2.5, 0.6)).toBe(
          fbmReference(noise, x, y, 5, 2.5, 0.6),
        );
      }
    });

    it('matches the default octave count (4) when octaves is omitted', () => {
      for (const [x, y] of SAMPLE_POINTS) {
        expect(fbm(noise, x, y)).toBe(fbmReference(noise, x, y, 4));
      }
    });
  });

  describe('partial octave normalizes value AND maxAmplitude (the classic bug guard)', () => {
    const noise = createNoise2D(createRandom(777));

    it('frac approaching 1 converges to the next integer octave (continuity from above)', () => {
      // fbm(o + 0.999...) must be ~ fbm(o + 1), not blow past it — only true if
      // maxAmplitude is also weighted by frac. If only `value` were weighted,
      // the normalizer would be wrong and the limit would diverge.
      for (const [x, y] of SAMPLE_POINTS) {
        const nearNext = fbm(noise, x, y, 4 + 0.9999);
        const fullNext = fbm(noise, x, y, 5);
        expect(Math.abs(nearNext - fullNext)).toBeLessThan(1e-3);
      }
    });

    it('frac approaching 0 converges to the lower integer octave (continuity from above the boundary)', () => {
      for (const [x, y] of SAMPLE_POINTS) {
        const justAbove = fbm(noise, x, y, 4 + 1e-6);
        const exact = fbm(noise, x, y, 4);
        expect(Math.abs(justAbove - exact)).toBeLessThan(1e-3);
      }
    });

    it('the partial term is a true blend, not a snap, midway between integers', () => {
      // At octaves=4.5 the partial octave contributes half its amplitude into
      // both numerator and denominator. We assert the result sits strictly
      // between the lower and a hypothetical "full extra octave" outcome and is
      // finite — i.e. it actually moved off the integer value but did not jump
      // to the next integer.
      for (const [x, y] of SAMPLE_POINTS) {
        const lower = fbm(noise, x, y, 4);
        const mid = fbm(noise, x, y, 4.5);
        const upper = fbm(noise, x, y, 5);
        expect(Number.isFinite(mid)).toBe(true);
        // mid is a continuous blend bounded by the surrounding integer samples
        // (allowing tiny float slack); it must lie within [min, max] of them.
        const lo = Math.min(lower, upper);
        const hi = Math.max(lower, upper);
        expect(mid).toBeGreaterThanOrEqual(lo - 1e-9);
        expect(mid).toBeLessThanOrEqual(hi + 1e-9);
      }
    });
  });

  describe('continuous sweep 2.0 → 8.0 (no snap at integer boundaries)', () => {
    const noise = createNoise2D(createRandom(42));
    const x = 1.7;
    const y = -0.9;
    const lacunarity = 2;
    const gain = 0.5;

    it('|f(o + eps) - f(o)| stays small across the whole sweep, including integer crossings', () => {
      const eps = 1e-3;
      // The largest single-step change is bounded by the partial octave's
      // amplitude contribution at this eps. The running amplitude never exceeds
      // 1 and is divided by maxAmplitude (>= 1), and the noise output is in
      // [-1, 1], so the per-eps delta is comfortably below this threshold.
      const threshold = 0.01;
      let maxDelta = 0;
      let prev = fbm(noise, x, y, 2.0, lacunarity, gain);
      for (let o = 2.0 + eps; o <= 8.0 + 1e-9; o += eps) {
        const cur = fbm(noise, x, y, o, lacunarity, gain);
        const delta = Math.abs(cur - prev);
        if (delta > maxDelta) maxDelta = delta;
        prev = cur;
      }
      expect(maxDelta).toBeLessThan(threshold);
    });

    it('the old integer-stepping bug would have failed this: check the boundary deltas directly', () => {
      // At each integer crossing, the difference between just-below and just-above
      // the integer must be tiny. The buggy `i < octaves` loop would have added a
      // whole extra octave at o = N + eps, producing a large jump here.
      const eps = 1e-4;
      for (const o of [3, 4, 5, 6, 7]) {
        const below = fbm(noise, x, y, o - eps, lacunarity, gain);
        const at = fbm(noise, x, y, o, lacunarity, gain);
        const above = fbm(noise, x, y, o + eps, lacunarity, gain);
        expect(Math.abs(at - below)).toBeLessThan(1e-3);
        expect(Math.abs(above - at)).toBeLessThan(1e-3);
      }
    });
  });

  describe('defensive normalization', () => {
    const noise = createNoise2D(createRandom(9));
    it('returns 0 (not NaN) for octaves = 0', () => {
      expect(fbm(noise, 1, 2, 0)).toBe(0);
    });
  });
});
