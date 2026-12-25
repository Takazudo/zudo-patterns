import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { citrusSliceToss } from '../citrus-slice-toss.js';
import { coffeeRingStains } from '../coffee-ring-stains.js';
import { sushiCounterRows } from '../sushi-counter-rows.js';
import { vegetableCrosscuts } from '../vegetable-crosscuts.js';
import { wrappedCandyToss } from '../wrapped-candy-toss.js';
import { illustrated50B06 } from '../registry/illustrated50-b06.js';

type ParamMap = Record<string, number>;

const EIGHT_COLORS: ColorScheme = {
  id: 'test:eight-colors',
  name: 'Eight colours',
  palette: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};
const THREE_COLORS: ColorScheme = {
  id: 'test:three-colors',
  name: 'Three colours',
  palette: ['#172033', '#f0bb58', '#55c7d8'],
};
const TWO_COLORS: ColorScheme = {
  id: 'test:two-colors',
  name: 'Two colours',
  palette: ['#172033', '#f1d98b'],
};

const PATTERNS = [
  citrusSliceToss,
  sushiCounterRows,
  wrappedCandyToss,
  vegetableCrosscuts,
  coffeeRingStains,
] as const;

const DEFAULTS: Record<string, ParamMap> = {
  'citrus-slice-toss': { sliceSize: 1, segmentCount: 9, wedgeRatio: 0.5, granularity: 1 },
  'sushi-counter-rows': { pieceSize: 1, varietyMix: 0.8, rowGap: 0.3, granularity: 1 },
  'wrapped-candy-toss': { candySize: 1, wrapperMix: 0.65, twistSize: 1, granularity: 1 },
  'vegetable-crosscuts': { pieceSize: 1, varietyMix: 1, detail: 0.7, granularity: 1 },
  'coffee-ring-stains': { ringSize: 1, stainStrength: 0.65, drips: 0.5, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'citrus-slice-toss': { sliceSize: 0.7, segmentCount: 12, wedgeRatio: 0, granularity: 1.7 },
  'sushi-counter-rows': { pieceSize: 0.75, varietyMix: 0.1, rowGap: 0.9, granularity: 1.7 },
  'wrapped-candy-toss': { candySize: 0.7, wrapperMix: 0, twistSize: 0.55, granularity: 1.7 },
  'vegetable-crosscuts': { pieceSize: 0.7, varietyMix: 0, detail: 0, granularity: 1.7 },
  'coffee-ring-stains': { ringSize: 1.4, stainStrength: 0.95, drips: 0, granularity: 1.7 },
};

function render(
  pattern: PatternGenerator,
  options: { width?: number; height?: number; params?: ParamMap; scheme?: ColorScheme; seed?: number; onDraw?: () => void } = {},
): Uint8Array {
  const { width = 160, height = 100, params, scheme = EIGHT_COLORS, seed = 6852, onDraw } = options;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const random = createRandom(seed);
  pattern.generate(ctx, {
    width,
    height,
    rand: () => {
      onDraw?.();
      return random();
    },
    colorScheme: scheme,
    ...(params ? { params: { ...params } } : {}),
  });
  return Uint8Array.from(ctx.getImageData(0, 0, width, height).data);
}

const equalBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** Share of pixels that differ clearly. */
function changedShare(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) >= 8) changed++;
  }
  return changed / (a.length / 4);
}

/** Share of pixels that are not the background colour. */
function inkShare(pixels: Uint8Array, scheme: ColorScheme): number {
  const background = Number.parseInt(scheme.palette[0].slice(1), 16);
  let ink = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]) !== background) ink++;
  }
  return ink / (pixels.length / 4);
}

describe('illustrated50-b06 direct pattern contract', () => {
  it('exports the exact registry batch in issue order', () => {
    expect(illustrated50B06).toEqual(PATTERNS);
    expect(PATTERNS.map((pattern) => pattern.name)).toEqual([
      'citrus-slice-toss',
      'sushi-counter-rows',
      'wrapped-candy-toss',
      'vegetable-crosscuts',
      'coffee-ring-stains',
    ]);
  });

  it('is static, with unique and searchable metadata', () => {
    for (const pattern of PATTERNS) {
      expect(pattern.animatable, pattern.name).toBeUndefined();
      expect(pattern.gpu, pattern.name).toBeUndefined();
      expect(pattern.perfScore, pattern.name).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description).toBe(pattern.description.trim());
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
    }
    expect(new Set(PATTERNS.map((pattern) => pattern.displayName)).size).toBe(PATTERNS.length);
    expect(new Set(PATTERNS.map((pattern) => pattern.description)).size).toBe(PATTERNS.length);
  });

  it('freezes control defaults and the canonical granularity control', () => {
    for (const pattern of PATTERNS) {
      const defs = pattern.paramDefs ?? [];
      expect(Object.fromEntries(defs.map((def) => [def.key, def.defaultValue])), pattern.name).toEqual(DEFAULTS[pattern.name]);
      expect(defs.find((def) => def.key === 'granularity')).toMatchObject({
        max: 5,
        step: 0.05,
        defaultValue: 1,
        granularity: true,
      });
    }
  });

  it.each(PATTERNS)('$name draws the same pixels for the same seed, and others for another seed', (pattern) => {
    expect(equalBytes(render(pattern), render(pattern))).toBe(true);
    const params = DEFAULTS[pattern.name];
    expect(changedShare(render(pattern, { params }), render(pattern, { params, seed: 77 }))).toBeGreaterThan(0.05);
  });

  it.each(PATTERNS)('$name shows its motifs with 8, 3 and 2 colours, wide and square', (pattern) => {
    for (const scheme of [EIGHT_COLORS, THREE_COLORS, TWO_COLORS]) {
      for (const [width, height] of [[160, 84], [100, 100]]) {
        const share = inkShare(render(pattern, { width, height, scheme, params: DEFAULTS[pattern.name] }), scheme);
        expect(share, `${scheme.name} ${width}x${height}`).toBeGreaterThan(0.08);
      }
    }
  });

  for (const pattern of PATTERNS) {
    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))(`${pattern.name} responds to %s without shifting the random stream`, (key, value) => {
      const defaults = DEFAULTS[pattern.name];
      const count = { base: 0, changed: 0 };
      const base = render(pattern, { width: 240, height: 150, params: defaults, onDraw: () => count.base++ });
      const changed = render(pattern, {
        width: 240,
        height: 150,
        params: { ...defaults, [key]: value },
        onDraw: () => count.changed++,
      });
      expect(changedShare(base, changed)).toBeGreaterThan(0.005);
      expect(count.changed).toBe(count.base);
    });
  }
});
