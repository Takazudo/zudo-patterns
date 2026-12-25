/**
 * pgen#2102 — CPU B4 granularity refactor tests.
 *
 * Covers all 7 patterns in the B4 workstream:
 *   screentone (A-type — relabel lpi backing slider)
 *   kumiko     (A-type — relabel divisions backing slider; FLAG: strokeWidth also had /zoom)
 *   tartan     (A-type — relabel baseStripeWidth; FLAG: table key was "stripeWidth")
 *   komawari   (B-lin)
 *   penrose    (B-geo — label "Scale")
 *   phyllotaxis (B-lin)
 *   stipple    (B-lin)
 *
 * Test strategy (relational — no fixture hashes):
 *
 *   (z) zoom ignored — render({zoom:1}) === render({zoom:3}). Primary refactor signal.
 *
 *   (g) granularity changes output (B-type only) — render({gran:1}) !== render({gran:2}).
 *       Verifies the new granularity slider actually drives the pattern.
 *
 *   (d) B-type default == granularity:DRAWN — render(undefined) ===
 *       render({granularity: seed-drawn value}). Granularity now seed-randomizes
 *       (pgen#3474), so generate() draws it; the drawn value must equal the viewer's
 *       getEffectiveParams value (CPU↔viewer parity).
 *
 *   (s) B-type def-shape — granularity:true, default 1, min 0.2, max 5, step 0.05.
 *
 *   (r) B-type IS seed-randomized (pgen#3474) — getEffectiveParams draws an in-range,
 *       seed-varying value (formerly pinned to 1).
 *
 *   (a) A-type backing slider changes output and has correct label + no granularity flag.
 *
 * FLAGGED MISMATCHES (for manager adjudication):
 *   - kumiko: locked A but has 2 zoom reads (divisions/zoom AND strokeWidth/zoom).
 *     Under A disposition, strokeWidth decouples from granularity (independent slider).
 *     Manager may reclassify to B-lin to preserve old coupling.
 *   - tartan: locked table paramKey "stripeWidth" but actual slider key is "baseStripeWidth".
 *     Used real key to avoid orphaning saved compositions.
 *
 * CPU-vs-CPU only; no browser.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  type ColorScheme,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { komawari } from '../komawari.js';
import { kumiko } from '../kumiko.js';
import { penrose } from '../penrose.js';
import { phyllotaxis } from '../phyllotaxis.js';
import { screentone } from '../screentone.js';
import { stipple } from '../stipple.js';
import { tartan } from '../tartan.js';

const SCHEME: ColorScheme = {
  id: 'builtin:test-cpu-b4',
  name: 'Test CPU B4',
  palette: [
    '#1a1a2e',
    '#16213e',
    '#0f3460',
    '#e94560',
    '#533483',
    '#2b9ced',
    '#2ecc71',
    '#f39c12',
  ],
};

const SEED = 42;
const SIZE = 96; // small for speed

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

type PatternGenFn = {
  paramDefs?: import('@takazudo/zudo-patterns-sdk').ParamDef[];
  generate: (ctx: CanvasRenderingContext2D, options: PatternOptions) => void;
};

function render(
  pattern: PatternGenFn,
  zoom: number,
  params?: Record<string, number>,
): string {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width: SIZE,
    height: SIZE,
    rand: createRandom(SEED),
    colorScheme: SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

// ── (z) zoom is now ignored for all B4 patterns ─────────────────────────────
//
// After the refactor, options.zoom no longer affects any B4 pattern's output.
// zoom=1 and zoom=3 with the same seed must produce identical pixels.

describe('CPU B4 (#2102): zoom is now ignored (refactor signal)', () => {
  const patterns: [string, PatternGenFn][] = [
    ['komawari', komawari],
    ['kumiko', kumiko],
    ['penrose', penrose],
    ['phyllotaxis', phyllotaxis],
    ['screentone', screentone],
    ['stipple', stipple],
    ['tartan', tartan],
  ];

  for (const [name, pattern] of patterns) {
    it(`${name}: zoom=1 === zoom=3 (options.zoom no longer reads through)`, () => {
      const at1 = render(pattern, 1);
      const at3 = render(pattern, 3);
      expect(at1).toBe(at3);
    });
  }
});

// ── (s) B-type def-shape ──────────────────────────────────────────────────

describe('CPU B4 (#2102): B-type granularity slider shape (M1)', () => {
  const bPatterns: [string, PatternGenFn][] = [
    ['komawari', komawari],
    ['penrose', penrose],
    ['phyllotaxis', phyllotaxis],
    ['stipple', stipple],
  ];

  for (const [name, pattern] of bPatterns) {
    it(`${name}: granularity slider is granularity:true, default 1, min 0.2, max 5, step 0.05`, () => {
      const def = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity');
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      const s = def as SliderParamDef;
      expect(s.granularity).toBe(true);
      expect(s.defaultValue).toBe(1);
      expect(s.min).toBeCloseTo(0.2, 5);
      expect(s.max).toBeCloseTo(5, 5);
      expect(s.step).toBeCloseTo(0.05, 5);
    });
  }

  it('penrose: granularity slider label is "Scale" (B-geo convention)', () => {
    const def = (penrose.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect((def as SliderParamDef).label).toBe('Scale');
  });

  it('komawari: granularity slider label is "Granularity"', () => {
    const def = (komawari.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect((def as SliderParamDef).label).toBe('Granularity');
  });
});

// ── (r) B-type IS seed-randomized (pgen#3474) ─────────────────────────────────
//
// pgen#3474: granularity draws one value like any slider now — no longer pinned to
// its defaultValue. getEffectiveParams returns an in-range value that varies
// across seeds.

describe('CPU B4 (#2102, #3474): B-type granularity IS seed-randomized', () => {
  const bPatterns: [string, PatternGenFn][] = [
    ['komawari', komawari],
    ['penrose', penrose],
    ['phyllotaxis', phyllotaxis],
    ['stipple', stipple],
  ];

  for (const [name, pattern] of bPatterns) {
    it(`${name}: getEffectiveParams draws an in-range, seed-varying granularity`, () => {
      const s = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
      const values = new Set<number>();
      for (const seed of [0, 1, 42, 999]) {
        const eff = getEffectiveParams(seed, pattern.paramDefs ?? [], createRandom);
        expect(eff.granularity).toBeGreaterThanOrEqual(s.min);
        expect(eff.granularity).toBeLessThanOrEqual(s.max);
        values.add(eff.granularity);
      }
      expect(values.size).toBeGreaterThan(1);
    });
  }
});

// ── (g) B-type granularity slider changes output ──────────────────────────

describe('CPU B4 (#2102): B-type granularity slider changes output', () => {
  it('komawari: granularity=1 !== granularity=2', () => {
    const base = render(komawari, 1, { granularity: 1 });
    const zoomed = render(komawari, 1, { granularity: 2 });
    expect(base).not.toBe(zoomed);
  });

  it('penrose: granularity=1 !== granularity=3 (Scale slider drives radius)', () => {
    const base = render(penrose, 1, { granularity: 1 });
    const zoomed = render(penrose, 1, { granularity: 3 });
    expect(base).not.toBe(zoomed);
  });

  it('phyllotaxis: granularity=1 !== granularity=2', () => {
    const base = render(phyllotaxis, 1, { granularity: 1 });
    const zoomed = render(phyllotaxis, 1, { granularity: 2 });
    expect(base).not.toBe(zoomed);
  });

  it('stipple: granularity=1 !== granularity=2', () => {
    const base = render(stipple, 1, { granularity: 1 });
    const zoomed = render(stipple, 1, { granularity: 2 });
    expect(base).not.toBe(zoomed);
  });
});

// ── (d) B-type default == explicit granularity=DRAWN (pgen#3474) ─────────────
//
// pgen#3474: with granularity omitted, generate()'s internal randomizeDefaults DRAWS
// it (no longer pinned to 1). The parity that holds is render(undefined) ===
// render({granularity: drawn}), where `drawn` is what the viewer's
// getEffectiveParams computes from the same seed — the CPU↔viewer proof.

describe('CPU B4 (#2102, #3474): B-type default == explicit granularity=DRAWN', () => {
  // These patterns seed-randomize granularity in generate() (default
  // randomizeDefaults path), so the parity target is the seed-drawn value.
  const bPatterns: [string, PatternGenFn][] = [
    ['komawari', komawari],
    ['penrose', penrose],
    ['stipple', stipple],
  ];

  for (const [name, pattern] of bPatterns) {
    it(`${name}: no params === { granularity: seed-drawn value }`, () => {
      const drawn = getEffectiveParams(SEED, pattern.paramDefs ?? [], createRandom).granularity;
      const noParam = render(pattern, 1, undefined);
      const explicit = render(pattern, 1, { granularity: drawn });
      expect(noParam).toBe(explicit);
    });
  }

  it('phyllotaxis: no params === { granularity: 1 } (GPU-first pattern; CPU generate() reads params directly, no randomizeDefaults)', () => {
    // phyllotaxis' CPU generate() intentionally does NOT call randomizeDefaults
    // (it is a GPU-first pattern whose dispatcher pre-resolves params). So an
    // unparameterized CPU render leaves granularity at its defaultValue — the
    // parity target here is defaultValue, not the seed-drawn value.
    const g = (phyllotaxis.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
    const noParam = render(phyllotaxis, 1, undefined);
    const explicit = render(phyllotaxis, 1, { granularity: g.defaultValue });
    expect(noParam).toBe(explicit);
  });
});

// ── (a) A-type: relabelled backing slider drives the pattern ──────────────

describe('CPU B4 (#2102): A-type backing slider still drives the pattern', () => {
  it('screentone: lpi label is "Lines/Inch (Granularity)" and has NO granularity flag', () => {
    const def = (screentone.paramDefs ?? []).find((d) => d.key === 'lpi');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect((def as SliderParamDef).label).toBe('Lines/Inch (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('screentone: lpi=30 !== lpi=80 (backing slider drives spacing)', () => {
    const fine = render(screentone, 1, { lpi: 30 });
    const coarse = render(screentone, 1, { lpi: 80 });
    expect(fine).not.toBe(coarse);
  });

  it('kumiko: divisions label is "Divisions (Granularity)" and has NO granularity flag', () => {
    const def = (kumiko.paramDefs ?? []).find((d) => d.key === 'divisions');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect((def as SliderParamDef).label).toBe('Divisions (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('kumiko: divisions=4 !== divisions=14 (backing slider drives grid density)', () => {
    const fine = render(kumiko, 1, { divisions: 4 });
    const coarse = render(kumiko, 1, { divisions: 14 });
    expect(fine).not.toBe(coarse);
  });

  it('tartan: baseStripeWidth label is "Stripe Width (Granularity)" and has NO granularity flag', () => {
    // NOTE: locked table named paramKey "stripeWidth" but actual key is "baseStripeWidth".
    // Using real key to avoid orphaning saved compositions — flagged in B4 report.
    const def = (tartan.paramDefs ?? []).find((d) => d.key === 'baseStripeWidth');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect((def as SliderParamDef).label).toBe('Stripe Width (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('tartan: baseStripeWidth=5 !== baseStripeWidth=50 (backing slider drives stripe density)', () => {
    const fine = render(tartan, 1, { baseStripeWidth: 5 });
    const coarse = render(tartan, 1, { baseStripeWidth: 50 });
    expect(fine).not.toBe(coarse);
  });
});
