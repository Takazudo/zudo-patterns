import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { contrastRatio, createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { creative50r2B05 } from '../registry/creative50r2-b05.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'hot-air-balloon-drift': { balloonSize: 1, balloonCount: 0.75, terrain: 0.55, granularity: 1 },
  'paper-plane-loops': { planeSize: 1, loops: 2, trailLength: 1, granularity: 1 },
  'kite-festival-tails': { kiteSize: 1, tailLength: 1, wind: 0.65, granularity: 1 },
  'lighthouse-beam-coast': { towerSize: 1, beams: 1, swell: 0.8, granularity: 1 },
  'cable-car-peaks': { peakSize: 1, cabins: 1, forest: 0.9, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'hot-air-balloon-drift': { balloonSize: 1.3, balloonCount: 0.4, terrain: 1, granularity: 1.8 },
  'paper-plane-loops': { planeSize: 1.3, loops: 1, trailLength: 0.5, granularity: 1.8 },
  'kite-festival-tails': { kiteSize: 1.3, tailLength: 0.5, wind: 0.2, granularity: 1.8 },
  'lighthouse-beam-coast': { towerSize: 1.3, beams: 0.5, swell: 0.3, granularity: 1.8 },
  'cable-car-peaks': { peakSize: 0.75, cabins: 1.8, forest: 0.3, granularity: 1.8 },
};

/** These have a horizon tied to the frame and read the backing scale themselves. */
const FRAMED = ['hot-air-balloon-drift', 'lighthouse-beam-coast', 'cable-car-peaks'];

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
  { scheme = FULL, seed = 6905, oversample = 1 }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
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
  const framed = FRAMED.includes(pattern.name);
  pattern.generate(ctx, framed ? withOversampleCompensation(options, pattern.paramDefs ?? [], pattern.name, oversample) : options);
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

/** Share of the commonest colour, and share of the pixels that stand clearly against it: skies and land are tints, so the bare background says little. */
function tones(data: Uint8ClampedArray) {
  const counts = new Map<string, number>();
  for (let i = 0; i < data.length; i += 4) {
    const hex = `#${[data[i], data[i + 1], data[i + 2]].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  const total = data.length / 4;
  const [top, count] = [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best));
  let clear = 0;
  for (const [hex, share] of counts) if (contrastRatio(hex, top) >= 3) clear += share;
  return { commonest: count / total, clear: clear / total };
}

describe('creative50r2-b05 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50r2B05.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r2B05)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r2B05.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      expect(changedShare(fixed, render(pattern, 120, 80, undefined, { seed: 6906 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 120, 80, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 120, 80, DEFAULTS[pattern.name], { ...oneColour, seed: 6906 }).data;
      expect(changedShare(layout, other)).toBeGreaterThan(0.05);
    });

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('stays readable with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      const { commonest, clear } = tones(data);
      expect(commonest).toBeLessThan(0.9);
      expect(clear).toBeGreaterThan(0.03);
    });

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))('changes with %s alone and draws as many numbers', (key, value) => {
      const base = render(pattern, 160, 100);
      const changed = render(pattern, 160, 100, { ...DEFAULTS[pattern.name], [key]: value });
      expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
      expect(changed.draws).toBe(base.draws);
    });

    it('shows the same middle on an expanded canvas', () => {
      const direct = render(pattern, 120, 80);
      const granularity = FRAMED.includes(pattern.name) ? 1 : 3;
      const expanded = render(pattern, 120, 80, { ...DEFAULTS[pattern.name], granularity }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});
