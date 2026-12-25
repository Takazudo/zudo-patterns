import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { creative50r7B02 } from '../registry/creative50r7-b02.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'rice-terrace-mirrors': { terraceSize: 1, flooded: 0.55, village: 0.8, granularity: 1 },
  'bamboo-grove-paths': { stemWidth: 1, density: 0.75, visitors: 0.8, granularity: 1 },
  'mangrove-root-tangle': { rootSize: 1, tangle: 0.75, wildlife: 0.8, granularity: 1 },
  'mineral-spring-pools': { poolSize: 1, ringCount: 7, steam: 0.6, granularity: 1 },
  'seabird-cliff-colonies': { birdSize: 1, crowding: 0.8, surf: 0.55, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'rice-terrace-mirrors': { terraceSize: 1.25, flooded: 0.95, village: 0.2, granularity: 1.8 },
  'bamboo-grove-paths': { stemWidth: 1.4, density: 0.35, visitors: 0.3, granularity: 1.8 },
  'mangrove-root-tangle': { rootSize: 1.4, tangle: 0.3, wildlife: 0.3, granularity: 1.8 },
  'mineral-spring-pools': { poolSize: 1.3, ringCount: 4, steam: 1, granularity: 1.8 },
  'seabird-cliff-colonies': { birdSize: 1.35, crowding: 0.3, surf: 1, granularity: 1.8 },
};

const FULL: ColorScheme = {
  id: 'test:full',
  name: 'Full palette',
  palette: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};
const ONE_FOREGROUND_LIGHT: ColorScheme = { id: 'test:one-light', name: 'One, light', palette: ['#f7f1e5', '#23395b'] };
const ONE_FOREGROUND_DARK: ColorScheme = { id: 'test:one-dark', name: 'One, dark', palette: ['#161a26', '#f0bb58'] };
const ALL_WHITE: ColorScheme = { id: 'test:white', name: 'All white', palette: Array(8).fill('#ffffff') };

function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  { scheme = FULL, seed = 6993, oversample = 1 }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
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

describe('creative50r7-b02 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50r7B02.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r7B02)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r7B02.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      expect(changedShare(fixed, render(pattern, 120, 80, undefined, { seed: 6994 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 120, 80, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 120, 80, DEFAULTS[pattern.name], { ...oneColour, seed: 6994 }).data;
      expect(changedShare(layout, other)).toBeGreaterThan(0.05);
    });

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('stays readable with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      const lightness: number[] = [];
      const counts = new Map<number, number>();
      for (let i = 0; i < data.length; i += 4) {
        lightness.push(0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2]);
        const color = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        counts.set(color, (counts.get(color) ?? 0) + 1);
      }
      lightness.sort((a, b) => a - b);
      const at = (share: number) => lightness[Math.floor(share * (lightness.length - 1))];
      expect(at(0.95) - at(0.05)).toBeGreaterThan(50);
      expect(Math.max(...counts.values()) / lightness.length).toBeLessThan(0.9);
    });

    it('still draws its subject when every colour is white', () => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme: ALL_WHITE });
      expect(changedShare(data, new Uint8ClampedArray(data.length).fill(255))).toBeGreaterThan(0.1);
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
