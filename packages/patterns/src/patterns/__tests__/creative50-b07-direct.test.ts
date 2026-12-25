import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { creative50B07 } from '../registry/creative50-b07.js';
import { TANGRAM_FIGURES } from '../tangram-figures.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'bookshelf-spines': { spineWidth: 1, leaning: 0.5, keepsakes: 0.5, granularity: 1 },
  'laundry-line-breeze': { lineCount: 3, breeze: 0.6, garmentMix: 0.7, granularity: 1 },
  'domino-chain-topple': { tileSize: 1, curve: 1, topple: 0.5, granularity: 1 },
  'marble-run-ramps': { rampLength: 1, partMix: 0.75, marbles: 0.7, granularity: 1 },
  'tangram-figures': { figureSize: 1, pieceGap: 0.08, figureMix: 0.85, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'bookshelf-spines': { spineWidth: 1.5, leaning: 1, keepsakes: 1, granularity: 1.8 },
  'laundry-line-breeze': { lineCount: 4, breeze: 1, garmentMix: 0, granularity: 1.8 },
  'domino-chain-topple': { tileSize: 1.2, curve: 0.3, topple: 0.8, granularity: 1.8 },
  'marble-run-ramps': { rampLength: 1.4, partMix: 0.4, marbles: 1, granularity: 1.8 },
  'tangram-figures': { figureSize: 1.3, pieceGap: 0.18, figureMix: 0.5, granularity: 1.8 },
};

const FULL: ColorScheme = {
  id: 'test:full',
  name: 'Full palette',
  palette: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};
const ONE_FOREGROUND_LIGHT: ColorScheme = { id: 'test:one-light', name: 'One, light', palette: ['#f7f1e5', '#23395b'] };
const ONE_FOREGROUND_DARK: ColorScheme = { id: 'test:one-dark', name: 'One, dark', palette: ['#161a26', '#f0bb58'] };

function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  { scheme = FULL, seed = 6851, oversample = 1 }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
) {
  const canvas = createCanvas(width * oversample, height * oversample);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  let draws = 0;
  const random = createRandom(seed);
  const options: PatternOptions = {
    width: canvas.width,
    height: canvas.height,
    rand: () => {
      draws++;
      return random();
    },
    colorScheme: scheme,
    ...(params ? { params: { ...params } } : {}),
  };
  pattern.generate(ctx, options);
  const inset = (oversample - 1) / 2;
  const data = ctx.getImageData(width * inset, height * inset, width, height).data;
  return { data, draws };
}

function changedShare(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (delta > 8) changed++;
  }
  return changed / (a.length / 4);
}

describe('creative50-b07 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50B07.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50B07)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50B07.filter((other) => other.description === pattern.description)).toHaveLength(1);
    });

    it('declares the documented controls and the standard granularity slider', () => {
      const defs = pattern.paramDefs ?? [];
      expect(Object.fromEntries(defs.map((def) => [def.key, def.defaultValue]))).toEqual(DEFAULTS[pattern.name]);
      expect(defs.find((def) => def.key === 'granularity')).toMatchObject({ max: 5, step: 0.05, granularity: true });
    });

    it('draws the same picture for the same seed and another one for another seed', () => {
      const first = render(pattern, 120, 80, undefined).data;
      expect(changedShare(first, render(pattern, 120, 80, undefined).data)).toBe(0);
      const fixed = render(pattern, 120, 80).data;
      expect(changedShare(fixed, render(pattern, 120, 80, undefined, { seed: 6852 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 120, 80, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 120, 80, DEFAULTS[pattern.name], { ...oneColour, seed: 6852 }).data;
      expect(changedShare(layout, other)).toBeGreaterThan(0.05);
    });

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('stays readable with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      const flat = new Uint8ClampedArray(data.length);
      const [r, g, b] = [1, 3, 5].map((at) => parseInt(scheme.palette[0].slice(at, at + 2), 16));
      for (let i = 0; i < flat.length; i += 4) flat.set([r, g, b, 255], i);
      const inked = changedShare(data, flat);
      expect(inked).toBeGreaterThan(0.1);
      expect(inked).toBeLessThan(0.97);
    });

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))('changes with %s alone and draws as many numbers', (key, value) => {
      const base = render(pattern, 160, 100);
      const changed = render(pattern, 160, 100, { ...DEFAULTS[pattern.name], [key]: value });
      expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
      expect(changed.draws).toBe(base.draws);
    });

    it('shows the same middle on an expanded canvas', () => {
      const direct = render(pattern, 120, 80);
      const expanded = render(pattern, 120, 80, { ...DEFAULTS[pattern.name], granularity: 3 }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});

type Corner = readonly [number, number];

const turnOf = (points: readonly Corner[]) =>
  points.reduce((sum, [x, y], i) => sum + x * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * y, 0) / 2;

/** What is left of one convex shape inside another. */
function overlap(subject: readonly Corner[], other: readonly Corner[]): number {
  const sign = Math.sign(turnOf(other));
  let rest = subject;
  for (let i = 0; i < other.length; i++) {
    const [ax, ay] = other[i];
    const [bx, by] = other[(i + 1) % other.length];
    const side = ([x, y]: Corner) => sign * ((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    rest = rest.flatMap((p, j): Corner[] => {
      const q = rest[(j + 1) % rest.length];
      const [from, to] = [side(p), side(q)];
      const kept: Corner[] = from >= 0 ? [p] : [];
      if (from * to >= 0) return kept;
      const t = from / (from - to);
      return [...kept, [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]];
    });
    if (rest.length === 0) return 0;
  }
  return Math.abs(turnOf(rest));
}

describe('tangram figures', () => {
  const R = Math.SQRT2;
  /** Sides of the seven pieces, shortest first, when the small triangle's short side is 1. */
  const SIDES = [[2, 2, 2 * R], [2, 2, 2 * R], [R, R, 2], [1, 1, R], [1, 1, R], [1, 1, 1, 1], [1, 1, R, R]];
  const AREAS = [2, 2, 1, 0.5, 0.5, 1, 1];

  it.each(Object.entries(TANGRAM_FIGURES))('builds the %s from the seven true pieces without an overlap', (_, { slanted, pieces }) => {
    const unit = slanted ? Math.SQRT1_2 : 1;
    const shapes = pieces.map((flat) =>
      Array.from({ length: flat.length / 2 }, (__, i): Corner => [flat[i * 2] * unit, flat[i * 2 + 1] * unit]),
    );
    expect(shapes).toHaveLength(7);
    shapes.forEach((points, index) => {
      const sides = points.map(([x, y], i) => Math.hypot(points[(i + 1) % points.length][0] - x, points[(i + 1) % points.length][1] - y));
      sides.sort((a, b) => a - b);
      expect(sides).toHaveLength(SIDES[index].length);
      sides.forEach((side, i) => expect(side).toBeCloseTo(SIDES[index][i], 6));
      expect(Math.abs(turnOf(points))).toBeCloseTo(AREAS[index], 6);
      for (const other of shapes.slice(index + 1)) expect(overlap(points, other)).toBeCloseTo(0, 6);
    });
  });
});
