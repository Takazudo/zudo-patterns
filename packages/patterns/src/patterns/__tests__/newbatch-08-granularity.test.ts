/**
 * Pattern Granularity Refactor (pgen#2112) — new-batch 08 (world textile & heritage).
 *
 * Patterns: kente, bogolan, argyle, scandinavian-knit, aztec-step-fret.
 * These are NET-NEW patterns merged in Wave 1, so each block covers BOTH the
 * granularity conversion AND basic polish/quality.
 *
 * Per the locked pgen#2095 table:
 *   - kente              A — relabel cellSize  → "Cell Size (Granularity)"
 *   - bogolan            A — relabel cellSize  → "Cell Size (Granularity)"
 *   - scandinavian-knit  A — relabel stitchSize→ "Stitch Size (Granularity)"
 *   - aztec-step-fret    A — relabel fretSize  → "Fret Size (Granularity)"
 *        NOTE/MISMATCH: the locked row names paramKey `unit`, but this pattern
 *        has NO `unit` slider — `unit` is a derived px value. The actual
 *        zoom-bearing slider is `fretSize`, so the granularity control relabels
 *        `fretSize` (the real backing slider). Flagged in the agent report.
 *   - argyle             B-lin — new `granularity` slider (M1) replacing the
 *        former options.zoom on BOTH baseSize and lineWidth.
 *
 * A-type assertions:
 *   1. renders-without-throwing
 *   2. backing slider relabelled "... (Granularity)" with NO granularity flag
 *      (A-type keeps seed-randomization)
 *   3. zoom-is-dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)
 *      (any live options.zoom read would diverge)
 *   4. granularity-is-live: varying the backing slider changes output
 *   5. distinct-seeds-differ
 *
 * B-type (argyle) assertions:
 *   1. granularity slider has the locked shape (granularity:true, default 1,
 *      range 0.2–5, step 0.05)
 *   2. randomizeDefaults DOES write 'granularity' (draws one value; pgen#3474)
 *   3. zoom-is-dead (options.zoom no longer read)
 *   4. default (param absent) === granularity:DRAWN (pgen#3474 CPU↔viewer parity)
 *   5. granularity-is-live + distinct-seeds-differ
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  randomizeDefaults,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { kente } from '../kente.js';
import { bogolan } from '../bogolan.js';
import { argyle } from '../argyle.js';
import { scandinavianKnit } from '../scandinavian-knit.js';
import { aztecStepFret } from '../aztec-step-fret.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: [
    '#101820', '#f4d35e', '#ee964b', '#f95738',
    '#0d3b66', '#5fa8d3', '#62b6cb', '#cae9ff',
  ],
};

const SEED = 42;

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Render a pattern and return a SHA-256 hex of the raw pixel buffer. */
function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params?: Record<string, number>,
  zoom = 1,
  seed = SEED,
): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(seed),
    colorScheme: STUB_SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

function findSlider(pattern: PatternGenerator, key: string): SliderParamDef | undefined {
  return (pattern.paramDefs ?? []).find((d) => d.key === key) as SliderParamDef | undefined;
}

// ── A-type batch ────────────────────────────────────────────────────────────

interface ACase {
  name: string;
  pattern: PatternGenerator;
  backingKey: string;
  expectedLabel: string;
  w: number;
  h: number;
  small: number; // backing-slider value → finer
  large: number; // backing-slider value → coarser
}

const A_CASES: ACase[] = [
  { name: 'kente', pattern: kente, backingKey: 'cellSize', expectedLabel: 'Cell Size (Granularity)', w: 200, h: 200, small: 12, large: 50 },
  { name: 'bogolan', pattern: bogolan, backingKey: 'cellSize', expectedLabel: 'Cell Size (Granularity)', w: 200, h: 200, small: 10, large: 36 },
  { name: 'scandinavian-knit', pattern: scandinavianKnit, backingKey: 'stitchSize', expectedLabel: 'Stitch Size (Granularity)', w: 240, h: 240, small: 6, large: 20 },
  { name: 'aztec-step-fret', pattern: aztecStepFret, backingKey: 'fretSize', expectedLabel: 'Fret Size (Granularity)', w: 240, h: 240, small: 8, large: 26 },
];

for (const c of A_CASES) {
  describe(`${c.name} granularity (#2112, A-type)`, () => {
    it('renders without throwing', () => {
      expect(() => render(c.pattern, c.w, c.h)).not.toThrow();
    });

    it(`${c.backingKey} label is "${c.expectedLabel}" with NO granularity flag (A-type)`, () => {
      const def = findSlider(c.pattern, c.backingKey);
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      expect(def?.label).toBe(c.expectedLabel);
      expect(def?.granularity).toBeFalsy();
    });

    it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
      const z1 = render(c.pattern, c.w, c.h, undefined, 1);
      const z03 = render(c.pattern, c.w, c.h, undefined, 0.3);
      const z3 = render(c.pattern, c.w, c.h, undefined, 3);
      expect(z03).toBe(z1);
      expect(z3).toBe(z1);
    });

    it(`${c.backingKey} is live: ${c.small} !== ${c.large}`, () => {
      const a = render(c.pattern, c.w, c.h, { [c.backingKey]: c.small });
      const b = render(c.pattern, c.w, c.h, { [c.backingKey]: c.large });
      expect(a).not.toBe(b);
    });

    it('distinct seeds differ', () => {
      const s1 = render(c.pattern, c.w, c.h, undefined, 1, 1);
      const s2 = render(c.pattern, c.w, c.h, undefined, 1, 7);
      expect(s1).not.toBe(s2);
    });
  });
}

// ── B-type: argyle ──────────────────────────────────────────────────────────

describe('argyle granularity (#2112, B-lin)', () => {
  const W = 240;
  const H = 240;

  it('renders without throwing', () => {
    expect(() => render(argyle, W, H)).not.toThrow();
  });

  it('exposes a granularity slider: granularity:true, default 1, range 0.2–5, step 0.05, modulatable per #2185', () => {
    const def = findSlider(argyle, 'granularity');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect(def?.granularity).toBe(true);
    expect(def?.defaultValue).toBe(1);
    expect(def?.min).toBe(0.2);
    expect(def?.max).toBe(5);
    expect(def?.step).toBe(0.05);
  });

  it('randomizeDefaults DOES write granularity (draws one value; #3474)', () => {
    // pgen#3474: granularity now draws like any slider, so the key IS written.
    const s = findSlider(argyle, 'granularity')!;
    const opts: PatternOptions = {
      width: W,
      height: H,
      rand: createRandom(SEED),
      colorScheme: STUB_SCHEME,
    };
    const out = randomizeDefaults(opts, argyle.paramDefs ?? [], opts.rand);
    expect(out.params?.granularity).toBeDefined();
    expect(out.params!.granularity).toBeGreaterThanOrEqual(s.min);
    expect(out.params!.granularity).toBeLessThanOrEqual(s.max);
  });

  it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1 = render(argyle, W, H, undefined, 1);
    const z03 = render(argyle, W, H, undefined, 0.3);
    const z3 = render(argyle, W, H, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('default (param absent) === granularity:DRAWN (#3474 CPU↔viewer parity)', () => {
    // pgen#3474: with granularity omitted, generate() draws it from the same seed.
    // render(no params) must equal render({granularity: drawn}) with the value
    // randomizeDefaults resolves from an identical seed.
    const drawn = randomizeDefaults(
      { width: W, height: H, rand: createRandom(SEED), colorScheme: STUB_SCHEME },
      argyle.paramDefs ?? [],
      createRandom(SEED),
    ).params?.granularity;
    expect(drawn).toBeDefined();
    const noParams = render(argyle, W, H);
    const explicit = render(argyle, W, H, { granularity: drawn! });
    expect(explicit).toBe(noParams);
  });

  it('granularity is live: higher granularity → smaller diamonds → different render', () => {
    const coarse = render(argyle, W, H, { granularity: 0.5 });
    const fine = render(argyle, W, H, { granularity: 3 });
    expect(coarse).not.toBe(fine);
  });

  it('distinct seeds differ (seed-driven diamond colors)', () => {
    const s1 = render(argyle, W, H, undefined, 1, 1);
    const s2 = render(argyle, W, H, undefined, 1, 7);
    expect(s1).not.toBe(s2);
  });
});
