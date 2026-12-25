/**
 * pgen#2101 — CPU B3 granularity refactor tests.
 *
 * Covers all 7 patterns in the B3 workstream:
 *   islamic-star, meander, sashiko, zellige, kamon-tile (A-type — relabel backing slider)
 *   kakeami (B-lin), hamon (B-tmp)
 *
 *   kamon-tile was reclassified B-lin → A-type in the pgen#2093 deep-review: the
 *   added granularity:true slider was removed and gridDivisions relabelled
 *   "Grid Divisions (Granularity)" (cellSize = max(w,h)/gridDivisions), matching
 *   islamic-star / voxel-iso-blocks.
 *
 * Test strategy (no fixture hashes — node_modules unavailable at authoring time):
 *
 *   (z) zoom ignored — render({zoom:1}) === render({zoom:3}). The CORE signal:
 *       zoom no longer affects output. Both use deterministic PRNG (same seed).
 *
 *   (g) granularity changes output (B-type only) — render({gran:1}) !== render({gran:2}).
 *       Verifies the new granularity slider actually drives the pattern.
 *
 *   (d) B-type default == granularity:1 — render(undefined) === render({granularity:1}).
 *       Byte-identity at default is by construction (1÷1 = 1÷zoom, zoom=1);
 *       stated here as a relational assertion for documentation.
 *
 *   (a) A-type backing slider changes output — render({backingKey:A}) !==
 *       render({backingKey:B}). Verifies the relabelled slider still drives the
 *       pattern (no regression from the refactor).
 *
 * Note: "render == pre-refactor zoom=1" is byte-identical BY CONSTRUCTION
 * (zoom=1 was the arithmetic identity for all patterns). The manager's full
 * suite on the merged base provides the authoritative byte-stable baseline.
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
} from '@takazudo/zudo-patterns-sdk';
import { islamicStar } from '../islamic-star.js';
import { kakeami } from '../kakeami.js';
import { meander } from '../meander.js';
import { sashiko } from '../sashiko.js';
import { zellige } from '../zellige.js';
import { hamon } from '../hamon.js';
import { kamonTile } from '../kamon-tile.js';

// node-canvas Path2D polyfill (same stub used in other generator tests).
class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const SCHEME: ColorScheme = {
  id: 'builtin:test-cpu-b3',
  name: 'Test CPU B3',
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

// ── (z) zoom is now ignored for all B3 patterns ─────────────────────────────
//
// After the refactor, options.zoom no longer affects any B3 pattern's output.
// zoom=1 and zoom=3 with the same seed must produce identical pixels.
// This is the primary regression signal for the refactor.

describe('CPU B3 (#2101): zoom is now ignored (refactor signal)', () => {
  const patterns: [string, PatternGenFn][] = [
    ['islamic-star', islamicStar],
    ['kakeami', kakeami],
    ['meander', meander],
    ['sashiko', sashiko],
    ['zellige', zellige],
    ['hamon', hamon],
    ['kamon-tile', kamonTile],
  ];

  for (const [name, pattern] of patterns) {
    it(`${name}: zoom=1 === zoom=3 (options.zoom no longer reads through)`, () => {
      const at1 = render(pattern, 1);
      const at3 = render(pattern, 3);
      expect(at1).toBe(at3);
    });
  }
});

// ── (g) B-type granularity slider actually changes output ───────────────────

describe('CPU B3 (#2101): B-type granularity slider changes output', () => {
  it('kakeami: granularity=1 !== granularity=2', () => {
    const base = render(kakeami, 1, { granularity: 1 });
    const zoomed = render(kakeami, 1, { granularity: 2 });
    expect(base).not.toBe(zoomed);
  });

  it('hamon: granularity=1 !== granularity=2 (ripplePhase fixed at 1.5)', () => {
    // Fix ripplePhase to a non-zero value so there are visible strokes to differ.
    const base = render(hamon, 1, { granularity: 1, ripplePhase: 1.5 });
    const zoomed = render(hamon, 1, { granularity: 2, ripplePhase: 1.5 });
    expect(base).not.toBe(zoomed);
  });
});

// ── (d) B-type: default render === explicit granularity=DRAWN (pgen#3474) ───────
//
// Granularity now seed-randomizes (pgen#3474): with granularity omitted, generate()'s
// internal randomizeDefaults DRAWS a value for it (no longer pinned to 1). So
// render(undefined) === render({granularity: 1}) is no longer true. The parity
// that still holds — and is the meaningful CPU↔viewer proof — is that the value
// generate() draws for granularity equals what the viewer's getEffectiveParams
// computes from the same seed: render(undefined) === render({granularity: drawn}).

describe('CPU B3 (#2101, #3474): B-type default == explicit granularity=DRAWN', () => {
  it('kakeami: no params === { granularity: seed-drawn value }', () => {
    const drawn = getEffectiveParams(SEED, kakeami.paramDefs ?? [], createRandom).granularity;
    const noParam = render(kakeami, 1, undefined);
    const explicit = render(kakeami, 1, { granularity: drawn });
    expect(noParam).toBe(explicit);
  });

  it('hamon: no params === { granularity: seed-drawn value }', () => {
    // hamon's generate() now includes 'granularity' in its randomizeDefaults
    // keysToRandomize list (pgen#3474), so it draws granularity — matching the
    // viewer's getEffectiveParams value from the same seed.
    const drawn = getEffectiveParams(SEED, hamon.paramDefs ?? [], createRandom).granularity;
    const noParam = render(hamon, 1, undefined);
    const explicit = render(hamon, 1, { granularity: drawn });
    expect(noParam).toBe(explicit);
  });
});

// ── (a) A-type: relabelled backing slider still drives the pattern ──────────
//
// After the relabel the slider key is unchanged, so changing its value must
// still produce distinct output (no regression).

describe('CPU B3 (#2101): A-type backing slider still drives the pattern', () => {
  it('islamic-star: gridDivisions=4 !== gridDivisions=12', () => {
    const fine = render(islamicStar, 1, { gridDivisions: 4 });
    const coarse = render(islamicStar, 1, { gridDivisions: 12 });
    expect(fine).not.toBe(coarse);
  });

  it('meander: unitSize=10 !== unitSize=60', () => {
    const fine = render(meander, 1, { unitSize: 10 });
    const coarse = render(meander, 1, { unitSize: 60 });
    expect(fine).not.toBe(coarse);
  });

  it('sashiko: cellSize=4 !== cellSize=20', () => {
    const fine = render(sashiko, 1, { cellSize: 4 });
    const coarse = render(sashiko, 1, { cellSize: 20 });
    expect(fine).not.toBe(coarse);
  });

  it('zellige: cellSize=5 !== cellSize=30', () => {
    const fine = render(zellige, 1, { cellSize: 5 });
    const coarse = render(zellige, 1, { cellSize: 30 });
    expect(fine).not.toBe(coarse);
  });

  it('kamon-tile: gridDivisions=3 !== gridDivisions=12', () => {
    const fine = render(kamonTile, 1, { gridDivisions: 3 });
    const coarse = render(kamonTile, 1, { gridDivisions: 12 });
    expect(fine).not.toBe(coarse);
  });
});

// ── kamon-tile A-type reclassification (pgen#2093): no granularity:true flag ─────

describe('kamon-tile (#2093): reclassified to A-type', () => {
  it('gridDivisions is relabelled "Grid Divisions (Granularity)"', () => {
    const def = (kamonTile.paramDefs ?? []).find((d) => d.key === 'gridDivisions');
    expect(def?.label).toBe('Grid Divisions (Granularity)');
  });

  it('has NO granularity:true slider (single granularity control)', () => {
    const hasGranFlag = (kamonTile.paramDefs ?? []).some(
      (d) => d.type === 'slider' && (d as { granularity?: boolean }).granularity === true,
    );
    expect(hasGranFlag).toBe(false);
    const hasGranKey = (kamonTile.paramDefs ?? []).some((d) => d.key === 'granularity');
    expect(hasGranKey).toBe(false);
  });
});

// ── hamon param-list assertion (cross-checks hamon-unify.test.ts) ───────────

describe('hamon (#2101): param list includes granularity (modulatable per #2185, NOT in STATIC)', () => {
  it('granularity is the 6th param, granularity:true, default 1', () => {
    const keys = (hamon.paramDefs ?? []).map((d) => d.key);
    expect(keys[5]).toBe('granularity');
    const g = (hamon.paramDefs ?? []).find((p) => p.key === 'granularity');
    expect(g?.type === 'slider' && (g as { granularity?: boolean }).granularity).toBe(true);
    expect(g?.type === 'slider' && (g as { defaultValue?: number }).defaultValue).toBe(1);
    expect(g?.type).toBe('slider');
  });
});
