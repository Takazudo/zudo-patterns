import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { creative50r9B04 } from '../registry/creative50r9-b04.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'teddy-hospital-wards': { bedSize: 1, plaid: 0.6, patients: 0.85, granularity: 1 },
  'net-mender-harbour': { meshSize: 1, tears: 0.5, harbourLife: 0.8, granularity: 1 },
  'crosshatched-city-canyons': { blockHeight: 1, hatching: 0.6, cityLife: 0.75, granularity: 1 },
  'weather-vane-rooftops': { vaneSize: 1, wind: 0.6, rooftops: 0.6, granularity: 1 },
  'light-bulb-gardens': { bulbSize: 1, growth: 0.6, current: 0.7, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'teddy-hospital-wards': { bedSize: 1.25, plaid: 0.1, patients: 0.3, granularity: 1.8 },
  'net-mender-harbour': { meshSize: 1.4, tears: 0.1, harbourLife: 0.2, granularity: 1.8 },
  'crosshatched-city-canyons': { blockHeight: 1.25, hatching: 0.2, cityLife: 0.2, granularity: 1.8 },
  'weather-vane-rooftops': { vaneSize: 1.25, wind: 0.1, rooftops: 0.2, granularity: 1.8 },
  'light-bulb-gardens': { bulbSize: 1.25, growth: 0.2, current: 0.2, granularity: 1.8 },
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
  { scheme = FULL, seed = 6887, oversample = 1 }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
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
  // All five read the backing scale themselves
  pattern.generate(ctx, withOversampleCompensation(options, pattern.paramDefs ?? [], pattern.name, oversample));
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

describe('creative50r9-b04 direct pattern contract', () => {
  it('exports the five patterns in registry order', () => {
    expect(creative50r9B04.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r9B04)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r9B04.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      expect(changedShare(fixed, render(pattern, 120, 80, undefined, { seed: 6888 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 120, 80, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 120, 80, DEFAULTS[pattern.name], { ...oneColour, seed: 6888 }).data;
      expect(changedShare(layout, other)).toBeGreaterThan(0.05);
    });

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('stays readable with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      // Measured against the commonest tone: a wall or a floor may cover the background colour completely.
      const tones = new Map<string, number>();
      for (let i = 0; i < data.length; i += 4) {
        const tone = `${data[i] >> 3},${data[i + 1] >> 3},${data[i + 2] >> 3}`;
        tones.set(tone, (tones.get(tone) ?? 0) + 1);
      }
      const inked = 1 - Math.max(...tones.values()) / (data.length / 4);
      expect(inked).toBeGreaterThan(0.1);
      expect(inked).toBeLessThan(0.97);
      expect(tones.size).toBeGreaterThan(8);
    });

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))('changes with %s alone and draws as many numbers', (key, value) => {
      const base = render(pattern, 160, 100);
      const changed = render(pattern, 160, 100, { ...DEFAULTS[pattern.name], [key]: value });
      expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
      expect(changed.draws).toBe(base.draws);
    });

    it('shows the same middle on an expanded canvas', () => {
      const direct = render(pattern, 120, 80);
      const expanded = render(pattern, 120, 80, DEFAULTS[pattern.name], { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});
