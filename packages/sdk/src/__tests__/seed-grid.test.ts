/**
 * pgen#2366 — exactness tests for the grid-bucket nearest-seed index
 * (`src/_seed-grid.ts`) against an in-test brute-force reference.
 *
 * The brute-force reference below replicates the ORIGINAL voronoi/crystal
 * per-pixel scans verbatim (index order, strict `<`), so agreement here —
 * on index, dist1Sq, AND dist2Sq, for every query — is the algorithmic half
 * of the pixel-parity proof (the rendered half is locked by
 * voronoi-crystal-grid-parity.test.ts).
 *
 * Edge cases from the issue: sparse buckets, dense buckets (5000 seeds),
 * seeds exactly on bucket boundaries, empty neighboring rings — plus exact
 * distance ties (duplicate seeds) where the lowest index must win.
 */
import { describe, it, expect } from 'vitest';
import { createRandom } from '../index.js';
import {
  buildSeedGrid,
  findNearestSeed,
  findTwoNearestSeeds,
  type TwoNearestResult,
} from '../seed-grid.js';

/** Verbatim copy of the original voronoi brute-force two-min scan. */
function bruteTwoNearest(
  xs: Float64Array,
  ys: Float64Array,
  x: number,
  y: number,
): TwoNearestResult {
  let minDist = Infinity;
  let secondMinDist = Infinity;
  let closestIdx = -1;
  for (let i = 0; i < xs.length; i++) {
    const dx = x - xs[i];
    const dy = y - ys[i];
    const dist = dx * dx + dy * dy;
    if (dist < minDist) {
      secondMinDist = minDist;
      minDist = dist;
      closestIdx = i;
    } else if (dist < secondMinDist) {
      secondMinDist = dist;
    }
  }
  return { index: closestIdx, dist1Sq: minDist, dist2Sq: secondMinDist };
}

/** Verbatim copy of the original crystal brute-force nearest scan. */
function bruteNearest(xs: Float64Array, ys: Float64Array, x: number, y: number): number {
  let minDist = Infinity;
  let closestIdx = -1;
  for (let i = 0; i < xs.length; i++) {
    const dx = x - xs[i];
    const dy = y - ys[i];
    const dist = dx * dx + dy * dy;
    if (dist < minDist) {
      minDist = dist;
      closestIdx = i;
    }
  }
  return closestIdx;
}

function assertFullAgreement(
  xs: Float64Array,
  ys: Float64Array,
  width: number,
  height: number,
  stride = 1,
): void {
  const grid = buildSeedGrid(xs, ys, width, height);
  const out: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };
  const mismatches: string[] = [];
  for (let y = 0; y < height && mismatches.length < 5; y += stride) {
    for (let x = 0; x < width && mismatches.length < 5; x += stride) {
      const ref = bruteTwoNearest(xs, ys, x, y);
      findTwoNearestSeeds(grid, x, y, out);
      if (out.index !== ref.index || out.dist1Sq !== ref.dist1Sq || out.dist2Sq !== ref.dist2Sq) {
        mismatches.push(
          `two-nearest @(${x},${y}): grid {${out.index}, ${out.dist1Sq}, ${out.dist2Sq}} ` +
            `!= brute {${ref.index}, ${ref.dist1Sq}, ${ref.dist2Sq}}`,
        );
      }
      const nearestIdx = findNearestSeed(grid, x, y);
      const refNearest = bruteNearest(xs, ys, x, y);
      if (nearestIdx !== refNearest) {
        mismatches.push(`nearest @(${x},${y}): grid ${nearestIdx} != brute ${refNearest}`);
      }
    }
  }
  expect(mismatches).toEqual([]);
}

function randomSeeds(count: number, width: number, height: number, seed: number) {
  const rand = createRandom(seed);
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    xs[i] = rand() * width;
    ys[i] = rand() * height;
  }
  return { xs, ys };
}

describe('seed-grid — exact agreement with brute-force reference (#2366)', () => {
  it('typical density: 40 seeds on 120×90, every pixel', () => {
    const { xs, ys } = randomSeeds(40, 120, 90, 77);
    assertFullAgreement(xs, ys, 120, 90);
  });

  it('dense buckets: 5000 seeds on 160×120 (slider maxima density), every pixel', () => {
    const { xs, ys } = randomSeeds(5000, 160, 120, 13);
    assertFullAgreement(xs, ys, 160, 120);
  });

  it('sparse buckets / empty neighboring rings: 2 far-apart seeds on 300×200', () => {
    // One seed near each opposite corner — the ring search must expand
    // through many fully-empty rings before it can prove the second nearest.
    const xs = new Float64Array([5.25, 295.5]);
    const ys = new Float64Array([4.75, 196.25]);
    assertFullAgreement(xs, ys, 300, 200);
  });

  it('single seed: dist2Sq stays Infinity everywhere (matches brute force)', () => {
    const xs = new Float64Array([150.5]);
    const ys = new Float64Array([80.25]);
    const grid = buildSeedGrid(xs, ys, 300, 160);
    const out: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };
    findTwoNearestSeeds(grid, 0, 0, out);
    expect(out.index).toBe(0);
    expect(out.dist2Sq).toBe(Infinity);
    assertFullAgreement(xs, ys, 300, 160, 7);
  });

  it('seeds exactly on bucket boundaries', () => {
    // cellSize = max(4, sqrt(120*120/9)) = 40 → boundaries at x,y ∈ {0,40,80,120}.
    const xs = new Float64Array([0, 40, 80, 40, 80, 119.5, 0, 40, 80]);
    const ys = new Float64Array([0, 0, 40, 40, 80, 80, 80, 119.5, 119.5]);
    assertFullAgreement(xs, ys, 120, 120);
  });

  it('exact ties (duplicate seeds): lowest index wins, dist2Sq === dist1Sq', () => {
    // Seeds 1 and 3 are exact duplicates; seed 4 duplicates seed 0.
    const xs = new Float64Array([10.5, 60.25, 90, 60.25, 10.5]);
    const ys = new Float64Array([12, 30.75, 55, 30.75, 12]);
    const grid = buildSeedGrid(xs, ys, 120, 80);
    const out: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    // Query exactly on the duplicate pair → dist 0 twice, index must be 1 (not 3).
    findTwoNearestSeeds(grid, 60.25, 30.75, out);
    expect(out.index).toBe(1);
    expect(out.dist1Sq).toBe(0);
    expect(out.dist2Sq).toBe(0);
    expect(findNearestSeed(grid, 60.25, 30.75)).toBe(1);

    assertFullAgreement(xs, ys, 120, 80);
  });

  it('equidistant non-duplicate seeds: query on the perpendicular bisector', () => {
    // Seeds symmetric around x=50 → every pixel on x=50 is an exact tie.
    const xs = new Float64Array([30, 70]);
    const ys = new Float64Array([40, 40]);
    const grid = buildSeedGrid(xs, ys, 100, 80);
    for (let y = 0; y < 80; y += 3) {
      expect(findNearestSeed(grid, 50, y)).toBe(0);
      const out: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };
      findTwoNearestSeeds(grid, 50, y, out);
      expect(out.index).toBe(0);
      expect(out.dist1Sq).toBe(out.dist2Sq);
    }
    assertFullAgreement(xs, ys, 100, 80);
  });

  it('clustered seeds: all 200 seeds inside one corner bucket region', () => {
    const rand = createRandom(99);
    const xs = new Float64Array(200);
    const ys = new Float64Array(200);
    for (let i = 0; i < 200; i++) {
      xs[i] = rand() * 12;
      ys[i] = rand() * 12;
    }
    assertFullAgreement(xs, ys, 240, 180, 2);
  });

  it('non-square canvas with anisotropic spread (catches col/row transposition)', () => {
    const { xs, ys } = randomSeeds(60, 400, 50, 5);
    assertFullAgreement(xs, ys, 400, 50, 2);
  });

  it('empty grid: returns -1 / Infinity', () => {
    const grid = buildSeedGrid(new Float64Array(0), new Float64Array(0), 100, 100);
    expect(findNearestSeed(grid, 50, 50)).toBe(-1);
    const out: TwoNearestResult = { index: 0, dist1Sq: 0, dist2Sq: 0 };
    findTwoNearestSeeds(grid, 50, 50, out);
    expect(out.index).toBe(-1);
    expect(out.dist1Sq).toBe(Infinity);
    expect(out.dist2Sq).toBe(Infinity);
  });
});
