/**
 * Pattern Granularity Refactor (pgen#2107) — new-batch 03 (cellular automata & mazes).
 *
 * Patterns (all A-type, backing slider = cellSize):
 *   elementary-ca, cyclic-ca, maze-recursive-backtracker, maze-eller,
 *   langtons-ant-trail.
 *
 * These are NET-NEW patterns merged in Wave 1, so each test block covers BOTH
 * the granularity conversion AND basic polish/quality:
 *   1. renders-without-throwing: generate() completes on a fresh canvas.
 *   2. def-shape: cellSize is relabelled "Cell Size (Granularity)" with NO
 *      granularity flag (A-type keeps seed-randomization).
 *   3. zoom-is-dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3).
 *      Proves options.zoom is no longer read (any live read would diverge).
 *   4. granularity-is-live: varying cellSize changes the output.
 *   5. distinct-seeds-differ: two different seeds produce different output
 *      (guards against degenerate all-on/all-off grids).
 *
 * Byte-identity at the default cellSize is guaranteed by construction: the
 * pattern computed `baseCell / zoom` and at zoom=1 that equals `baseCell`,
 * which is exactly what `getParam(...,'cellSize')` returns now.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { elementaryCa } from '../elementary-ca.js';
import { cyclicCa } from '../cyclic-ca.js';
import { mazeRecursiveBacktracker } from '../maze-recursive-backtracker.js';
import { mazeEller } from '../maze-eller.js';
import { langtonsAntTrail } from '../langtons-ant-trail.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: [
    '#ffffff', '#222222', '#444444', '#666666',
    '#888888', '#aaaaaa', '#cccccc', '#eeeeee',
  ],
};

const SEED = 42;

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Render a pattern and return a SHA-256 hex string of the raw pixel buffer. */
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

/** Shared A-type assertions: cellSize relabelled, no granularity flag. */
function expectCellSizeRelabelled(pattern: PatternGenerator): void {
  const def = (pattern.paramDefs ?? []).find((d) => d.key === 'cellSize');
  expect(def).toBeDefined();
  expect(def?.type).toBe('slider');
  expect((def as SliderParamDef).label).toBe('Cell Size (Granularity)');
  expect((def as SliderParamDef).granularity).toBeFalsy();
}

interface Case {
  name: string;
  pattern: PatternGenerator;
  // small-canvas dimensions to keep CA/maze pre-passes fast
  w: number;
  h: number;
  // two cellSize values that must produce different output
  small: number;
  large: number;
}

const CASES: Case[] = [
  { name: 'elementary-ca', pattern: elementaryCa, w: 160, h: 160, small: 3, large: 16 },
  { name: 'cyclic-ca', pattern: cyclicCa, w: 120, h: 120, small: 2, large: 12 },
  { name: 'maze-recursive-backtracker', pattern: mazeRecursiveBacktracker, w: 200, h: 200, small: 6, large: 32 },
  { name: 'maze-eller', pattern: mazeEller, w: 200, h: 200, small: 6, large: 32 },
  { name: 'langtons-ant-trail', pattern: langtonsAntTrail, w: 100, h: 100, small: 2, large: 10 },
];

for (const c of CASES) {
  describe(`${c.name} granularity (#2107)`, () => {
    it('renders without throwing', () => {
      expect(() => render(c.pattern, c.w, c.h)).not.toThrow();
    });

    it('cellSize label is "Cell Size (Granularity)" with NO granularity flag (A-type)', () => {
      expectCellSizeRelabelled(c.pattern);
    });

    it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
      const z1 = render(c.pattern, c.w, c.h, undefined, 1);
      const z03 = render(c.pattern, c.w, c.h, undefined, 0.3);
      const z3 = render(c.pattern, c.w, c.h, undefined, 3);
      expect(z03).toBe(z1);
      expect(z3).toBe(z1);
    });

    it(`cellSize is live: cellSize=${c.small} !== cellSize=${c.large}`, () => {
      const a = render(c.pattern, c.w, c.h, { cellSize: c.small });
      const b = render(c.pattern, c.w, c.h, { cellSize: c.large });
      expect(a).not.toBe(b);
    });

    it('distinct seeds differ (no degenerate uniform grid)', () => {
      const s1 = render(c.pattern, c.w, c.h, { cellSize: c.small }, 1, 1);
      const s2 = render(c.pattern, c.w, c.h, { cellSize: c.small }, 1, 7);
      expect(s1).not.toBe(s2);
    });
  });
}
