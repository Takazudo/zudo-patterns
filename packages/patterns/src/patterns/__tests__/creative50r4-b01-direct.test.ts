import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { creative50r4B01 } from '../registry/creative50r4-b01.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'romanesco-spiral-heads': { headSize: 1, budDepth: 0.7, leaves: 0.7, granularity: 1 },
  'leaf-vein-skeletons': { leafSize: 1, veinDetail: 0.7, overlap: 0.6, granularity: 1 },
  'frost-fern-panes': { frostGrowth: 0.7, feather: 1, paneSize: 1, granularity: 1 },
  'nautilus-shell-cutaways': { shellSize: 1, chambers: 1, pearl: 0.65, granularity: 1 },
  'mushroom-gill-undersides': { capSize: 1, gillDensity: 1, undergrowth: 0.65, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'romanesco-spiral-heads': { headSize: 1.25, budDepth: 0.3, leaves: 0.3, granularity: 1.8 },
  'leaf-vein-skeletons': { leafSize: 1.3, veinDetail: 0.3, overlap: 0.2, granularity: 1.8 },
  'frost-fern-panes': { frostGrowth: 0.45, feather: 1.4, paneSize: 1.35, granularity: 1.8 },
  'nautilus-shell-cutaways': { shellSize: 1.2, chambers: 0.6, pearl: 0.2, granularity: 1.8 },
  'mushroom-gill-undersides': { capSize: 1.25, gillDensity: 0.5, undergrowth: 0.3, granularity: 1.8 },
};

/** A window and a forest floor belong to the frame. These patterns read the backing scale themselves. */
const FRAMED = ['frost-fern-panes', 'mushroom-gill-undersides'];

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
  { scheme = FULL, seed = 6935, oversample = 1 }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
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

describe('creative50r4-b01 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50r4B01.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r4B01)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r4B01.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      expect(changedShare(fixed, render(pattern, 120, 80, undefined, { seed: 6936 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 120, 80, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 120, 80, DEFAULTS[pattern.name], { ...oneColour, seed: 6936 }).data;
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

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))('changes with %s alone and draws as many numbers', (key, value) => {
      const base = render(pattern, 160, 100);
      const changed = render(pattern, 160, 100, { ...DEFAULTS[pattern.name], [key]: value });
      expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
      expect(changed.draws).toBe(base.draws);
    });

    it('still shows its subject with every slider at its minimum', () => {
      const lowest = Object.fromEntries((pattern.paramDefs ?? []).map((def) => [def.key, Number((def as { min?: number }).min)]));
      for (let seed = 1; seed <= 6; seed++) {
        const { data } = render(pattern, 300, 200, lowest, { seed });
        const counts = new Map<number, number>();
        for (let i = 0; i < data.length; i += 4) {
          const color = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
          counts.set(color, (counts.get(color) ?? 0) + 1);
        }
        expect(Math.max(...counts.values()) / (data.length / 4)).toBeLessThan(0.9);
      }
    });

    it('shows the same middle on an expanded canvas', () => {
      const direct = render(pattern, 120, 80);
      const granularity = FRAMED.includes(pattern.name) ? 1 : 3;
      const expanded = render(pattern, 120, 80, { ...DEFAULTS[pattern.name], granularity }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});
