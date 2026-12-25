/**
 * pgen#2366 — voronoi/crystal grid-bucket optimization: pixel-parity lock.
 *
 * BASELINE PROCEDURE (mandatory, per issue pgen#2366): the fixture JSON in
 * `__fixtures__/voronoi-crystal-baseline.json` was generated from the
 * UNCHANGED O(W×H×N) brute-force implementation BEFORE the grid-bucket
 * optimization landed, and committed first. The optimized implementation
 * must reproduce every hash byte-for-byte — same (seed, params) must render
 * identical pixels (product determinism contract).
 *
 * DO NOT regenerate this fixture to "fix" a failure here. A hash mismatch
 * means the optimization changed rendered pixels, which is a bug in the
 * optimization. Regeneration (UPDATE_VC_BASELINE=1 pnpm exec vitest run
 * <this file>) is only legitimate when voronoi/crystal output is being
 * intentionally changed for visual reasons.
 *
 * Case matrix: 3 seeds × 3 granularity values per pattern, plus edge cases —
 * dense (slider maxima: 5000 seeds voronoi / 2500 crystal), sparse (minimum
 * seed counts → mostly-empty buckets), and a thin-border voronoi case that
 * stresses the exact F2−F1 border threshold comparison. Canvas is
 * non-square (200×160) to catch any x/y (col/row) transposition.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { voronoi } from '../voronoi.js';
import { crystal } from '../crystal.js';

const SCHEME: ColorScheme = {
  id: 'builtin:vc-parity',
  name: 'VC Parity',
  palette: [
    '#101820', // bg
    '#f4d35e',
    '#ee964b',
    '#f95738',
    '#0d3b66',
    '#5fa8d3',
    '#62b6cb',
    '#cae9ff',
  ],
};

const WIDTH = 200;
const HEIGHT = 160;

interface BaselineCase {
  id: string;
  pattern: PatternGenerator;
  seed: number;
  params?: Record<string, number>;
}

const SEEDS = [11, 4242, 987651];
const GRANULARITIES = [0.5, 1, 2.5];

const CASES: BaselineCase[] = [];

for (const [name, pattern] of [
  ['voronoi', voronoi],
  ['crystal', crystal],
] as const) {
  for (const seed of SEEDS) {
    for (const g of GRANULARITIES) {
      CASES.push({
        id: `${name}-seed${seed}-g${g}`,
        pattern,
        seed,
        params: { granularity: g },
      });
    }
  }
}

// Edge cases.
CASES.push(
  // Dense: slider maxima → 200 × 5² = 5000 seeds (voronoi), 100 × 5² = 2500 (crystal).
  {
    id: 'voronoi-dense-5000',
    pattern: voronoi,
    seed: 11,
    params: { seedCount: 200, granularity: 5 },
  },
  {
    id: 'crystal-dense-2500',
    pattern: crystal,
    seed: 11,
    params: { seedCount: 100, granularity: 5 },
  },
  // Sparse: slider minima → numSeeds floors kick in (10 voronoi / 8 crystal);
  // grid buckets are almost all empty, ring search must expand across them.
  {
    id: 'voronoi-sparse-10',
    pattern: voronoi,
    seed: 4242,
    params: { seedCount: 5, granularity: 0.2 },
  },
  {
    id: 'crystal-sparse-8',
    pattern: crystal,
    seed: 4242,
    params: { seedCount: 5, granularity: 0.2 },
  },
  // Thin border: stresses exact d2 − d1 < threshold comparisons near the edge.
  {
    id: 'voronoi-thinborder-seed11-g1',
    pattern: voronoi,
    seed: 11,
    params: { borderWidth: 0.5, granularity: 1 },
  },
);

function renderHash(c: BaselineCase): string {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width: WIDTH,
    height: HEIGHT,
    rand: createRandom(c.seed),
    colorScheme: SCHEME,
    params: c.params,
  };
  c.pattern.generate(ctx, opts);
  return createHash('sha256').update(new Uint8Array(canvas.toBuffer('raw'))).digest('hex');
}

const FIXTURE_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '__fixtures__',
  'voronoi-crystal-baseline.json',
);

const UPDATE = process.env.UPDATE_VC_BASELINE === '1';

describe('voronoi/crystal — locked pixel baselines (#2366)', () => {
  if (UPDATE) {
    it('regenerates the baseline fixture (UPDATE_VC_BASELINE=1)', () => {
      const hashes: Record<string, string> = {};
      for (const c of CASES) {
        hashes[c.id] = renderHash(c);
      }
      mkdirSync(path.dirname(FIXTURE_PATH), { recursive: true });
      writeFileSync(FIXTURE_PATH, `${JSON.stringify(hashes, null, 2)}\n`);
      expect(Object.keys(hashes)).toHaveLength(CASES.length);
    });
    return;
  }

  const fixture: Record<string, string> = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));

  it('fixture covers exactly the current case matrix', () => {
    expect(Object.keys(fixture).sort()).toEqual(CASES.map((c) => c.id).sort());
  });

  for (const c of CASES) {
    it(`${c.id} renders pixel-identical to the locked baseline`, () => {
      expect(renderHash(c)).toBe(fixture[c.id]);
    });
  }
});
