import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { creative50B02 } from '../registry/creative50-b02.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'paper-quilling-coils': { coilSize: 1, turns: 5, looseness: 0.45, granularity: 1 },
  'papel-picado-banners': { flagSize: 1, cutDensity: 0.65, sway: 0.45, granularity: 1 },
  'suminagashi-ink-rings': { drops: 3, drift: 0.85, ringCount: 18, granularity: 1 },
  'kirigami-slit-lattice': { slitLength: 0.8, stretch: 0.8, shadow: 0.7, granularity: 1 },
  'miura-fold-sheet': { facetSize: 1, foldDepth: 0.65, wave: 0.55, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'paper-quilling-coils': { coilSize: 1.3, turns: 8, looseness: 0.9, granularity: 1.8 },
  'papel-picado-banners': { flagSize: 1.3, cutDensity: 0.2, sway: 1, granularity: 1.8 },
  'suminagashi-ink-rings': { drops: 5, drift: 0.3, ringCount: 28, granularity: 1.8 },
  'kirigami-slit-lattice': { slitLength: 0.65, stretch: 0.5, shadow: 0.3, granularity: 1.8 },
  'miura-fold-sheet': { facetSize: 1.4, foldDepth: 1, wave: 1, granularity: 1.8 },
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

function flat(color: string, length: number): Uint8ClampedArray {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const data = new Uint8ClampedArray(length);
  for (let i = 0; i < length; i += 4) data.set([r, g, b, 255], i);
  return data;
}

describe('creative50-b02 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50B02.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50B02)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50B02.filter((other) => other.description === pattern.description)).toHaveLength(1);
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

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('is not one flat colour with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      for (const color of scheme.palette) {
        expect(changedShare(data, flat(color, data.length))).toBeGreaterThan(0.1);
      }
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
