import { describe, it, expect } from 'vitest';
import { createRandom, createFrameRandom } from '../seeded-random.js';
import { hashString } from '../hash.js';

/**
 * Collect the first `count` values from a PRNG factory call.
 */
function take(rand: () => number, count: number): number[] {
  return Array.from({ length: count }, () => rand());
}

describe('createRandom', () => {
  it('returns consistent first 10 values for the same numeric seed', () => {
    const seed = hashString('hello-world');
    const first = take(createRandom(seed), 10);
    const second = take(createRandom(seed), 10);
    expect(first).toEqual(second);
  });

  it('returns different values for different numeric seeds', () => {
    const a = take(createRandom(hashString('seed-a')), 10);
    const b = take(createRandom(hashString('seed-b')), 10);
    expect(a).not.toEqual(b);
  });
});

describe('createFrameRandom', () => {
  it('same (seed, frameIndex) always produces same first 10 values', () => {
    const first = take(createFrameRandom('my-pattern', 5), 10);
    // Call again — must be byte-identical regardless of what happened in between
    const second = take(createFrameRandom('my-pattern', 5), 10);
    expect(first).toEqual(second);
  });

  it('different frameIndex (same seed) produces different first values', () => {
    const frame5 = take(createFrameRandom('my-pattern', 5), 10);
    const frame6 = take(createFrameRandom('my-pattern', 6), 10);
    expect(frame5).not.toEqual(frame6);
  });

  it('different seed (same frameIndex) produces different first values', () => {
    const seedA = take(createFrameRandom('seed-a', 0), 10);
    const seedB = take(createFrameRandom('seed-b', 0), 10);
    expect(seedA).not.toEqual(seedB);
  });

  it('separates seed and frameIndex to avoid string-concat collisions', () => {
    // ("abc1", 23) must differ from ("abc12", 3)
    const a = take(createFrameRandom('abc1', 23), 10);
    const b = take(createFrameRandom('abc12', 3), 10);
    expect(a).not.toEqual(b);
  });

  it('frame 0 differs from frame 1', () => {
    const frame0 = take(createFrameRandom('test-seed', 0), 1);
    const frame1 = take(createFrameRandom('test-seed', 1), 1);
    expect(frame0[0]).not.toBe(frame1[0]);
  });
});

describe('createFrameRandom order independence', () => {
  // F-7: calling createFrameRandom(seed, N) after calling createFrameRandom(seed, 0)
  // must yield the same values as calling createFrameRandom(seed, N) alone.
  // This proves the factory has no hidden call-order dependency — it derives
  // its internal state purely from (seed, frameIndex), never from prior calls.
  it('frame 5 values are the same whether or not frame 0 was called first', () => {
    const seed = 'order-independence-probe';

    // Direct path: only call frame 5
    const direct = take(createFrameRandom(seed, 5), 10);

    // Sequential path: call frame 0 first (consuming its PRNG sequence),
    // then call frame 5. Both paths must produce identical values for frame 5.
    take(createFrameRandom(seed, 0), 10); // consume frame 0 — must not affect frame 5
    const afterFrame0 = take(createFrameRandom(seed, 5), 10);

    expect(afterFrame0).toEqual(direct);
  });

  it('frame 5 values are unchanged after calling frames 1, 2, 3, 4 in sequence', () => {
    const seed = 'multi-frame-order-probe';

    // Direct path: only call frame 5
    const direct = take(createFrameRandom(seed, 5), 10);

    // Sequential path: consume frames 1-4, then check frame 5
    for (let f = 1; f <= 4; f++) {
      take(createFrameRandom(seed, f), 10);
    }
    const afterSequence = take(createFrameRandom(seed, 5), 10);

    expect(afterSequence).toEqual(direct);
  });
});

describe('createRandom backward compatibility', () => {
  it('first 10 values for a known seed are unchanged', () => {
    // Snapshot the first 10 values for a stable seed so any future change
    // to createRandom that alters output is caught immediately.
    const rand = createRandom(0xdeadbeef);
    const values = take(rand, 10);
    // Baseline snapshot captured on first implementation — must not change.
    const snapshot = [
      0.9413696140982211,
      0.26719574979506433,
      0.772033357527107,
      0.35816076025366783,
      0.47554167779162526,
      0.8382313968613744,
      0.11277393717318773,
      0.3172087538987398,
      0.08845077874138951,
      0.24492621840909123,
    ];
    // Allow a tiny floating-point tolerance just in case host differs,
    // but the values must be very close (within 1e-12).
    values.forEach((v, i) => {
      expect(v).toBeCloseTo(snapshot[i], 10);
    });
  });
});
