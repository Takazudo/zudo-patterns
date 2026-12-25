import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { creative50r6B02 } from '../registry/creative50r6-b02.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'subway-line-creatures': { creatureSize: 1, lineWidth: 1, stations: 0.75, granularity: 1 },
  'treehouse-village-bridges': { trunkSize: 1, houses: 0.9, bridges: 0.9, granularity: 1 },
  'volcano-lava-cutaways': { volcanoSize: 1, activity: 0.8, layers: 0.75, granularity: 1 },
  'escalator-crossing-halls': { escalatorSize: 1, crossings: 0.8, crowd: 0.75, granularity: 1 },
  'spiral-stairwell-views': { stairwellSize: 1, turns: 3, visitors: 0.75, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'subway-line-creatures': { creatureSize: 1.15, lineWidth: 1.3, stations: 0.3, granularity: 1.8 },
  'treehouse-village-bridges': { trunkSize: 1.35, houses: 0.5, bridges: 0.4, granularity: 1.8 },
  'volcano-lava-cutaways': { volcanoSize: 1.2, activity: 0.3, layers: 0.4, granularity: 1.8 },
  'escalator-crossing-halls': { escalatorSize: 1.2, crossings: 0.4, crowd: 0.3, granularity: 1.8 },
  'spiral-stairwell-views': { stairwellSize: 0.8, turns: 5, visitors: 0.3, granularity: 1.8 },
};

/** Its rows of volcanoes grow more slowly than the granularity, so it reads the backing scale itself. */
const FRAMED = ['volcano-lava-cutaways'];

const FULL: ColorScheme = {
  id: 'test:full',
  name: 'Full palette',
  palette: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};
const ONE_FOREGROUND_LIGHT: ColorScheme = { id: 'test:one-light', name: 'One, light', palette: ['#f7f1e5', '#23395b'] };
const ONE_FOREGROUND_DARK: ColorScheme = { id: 'test:one-dark', name: 'One, dark', palette: ['#161a26', '#f0bb58'] };
const ALL_EQUAL: ColorScheme = { id: 'test:equal', name: 'All equal', palette: Array.from({ length: 8 }, () => '#ffffff') };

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

/** The ground of these scenes is a mixed colour, not the palette's background, so the commonest colour stands for it. */
function shareBesideCommonest(data: Uint8ClampedArray): number {
  const counts = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    const color = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const [color] = [...counts].reduce((most, entry) => (entry[1] > most[1] ? entry : most));
  const flat = new Uint8ClampedArray(data.length);
  for (let i = 0; i < flat.length; i += 4) flat.set([color >> 16, (color >> 8) & 255, color & 255, 255], i);
  return changedShare(data, flat);
}

describe('creative50r6-b02 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50r6B02.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r6B02)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r6B02.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      const inked = shareBesideCommonest(render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme }).data);
      expect(inked).toBeGreaterThan(0.1);
      expect(inked).toBeLessThan(0.97);
    });

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))('changes with %s alone and draws as many numbers', (key, value) => {
      const base = render(pattern, 160, 100);
      const changed = render(pattern, 160, 100, { ...DEFAULTS[pattern.name], [key]: value });
      expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
      expect(changed.draws).toBe(base.draws);
    });

    it('draws without errors when every colour is the same', () => {
      expect(render(pattern, 120, 80, DEFAULTS[pattern.name], { scheme: ALL_EQUAL }).data[3]).toBe(255);
    });

    it('still shows a full picture with every slider at its minimum', () => {
      const lowest = Object.fromEntries((pattern.paramDefs ?? []).map((def) => [def.key, 'min' in def ? def.min : 0]));
      for (let seed = 1; seed <= 6; seed++) {
        const { data } = render(pattern, 300, 200, lowest, { seed });
        const flat = new Uint8ClampedArray(data.length);
        for (let i = 0; i < flat.length; i += 4) flat.set(data.subarray(0, 4), i);
        expect(changedShare(data, flat)).toBeGreaterThan(0.03);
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
