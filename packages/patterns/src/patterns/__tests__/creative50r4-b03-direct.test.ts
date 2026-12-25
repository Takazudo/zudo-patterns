import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { creative50r4B03 } from '../registry/creative50r4-b03.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'viking-longship-fleet': { shipSize: 1, sails: 1, waves: 1, granularity: 1 },
  'carved-beast-doors': { beastWidth: 1, loops: 4, relief: 0.75, granularity: 1 },
  'wax-print-bird-cloth': { motifSize: 1, crackle: 0.6, groundPattern: 0.7, granularity: 1 },
  'painted-house-fronts': { houseSize: 1, muralDetail: 0.7, street: 0.75, granularity: 1 },
  'beaded-collar-rings': { collarSize: 1, beadSize: 1, fringe: 0.65, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'viking-longship-fleet': { shipSize: 1.25, sails: 0.4, waves: 0.4, granularity: 1.8 },
  'carved-beast-doors': { beastWidth: 1.3, loops: 2, relief: 0.3, granularity: 1.8 },
  'wax-print-bird-cloth': { motifSize: 1.2, crackle: 0.1, groundPattern: 0.2, granularity: 1.8 },
  'painted-house-fronts': { houseSize: 1.25, muralDetail: 0.2, street: 0.2, granularity: 1.8 },
  'beaded-collar-rings': { collarSize: 1.25, beadSize: 1.5, fringe: 0.2, granularity: 1.8 },
};

/** These have a sky and a ground tied to the frame and read the backing scale themselves. */
const FRAMED = ['viking-longship-fleet', 'painted-house-fronts'];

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
  { scheme = FULL, seed = 6936, oversample = 1 }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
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

/** Wood, cloth and painted walls cover the whole canvas, so the ground to compare with is not always the background colour. */
function commonest(data: Uint8ClampedArray): number[] {
  const counts = new Map<string, number>();
  for (let i = 0; i < data.length; i += 4) {
    const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0].split(',').map(Number);
}

function filledWith({ length }: Uint8ClampedArray, [r, g, b]: number[]): Uint8ClampedArray {
  const flat = new Uint8ClampedArray(length);
  for (let i = 0; i < length; i += 4) flat.set([r, g, b, 255], i);
  return flat;
}

describe('creative50r4-b03 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50r4B03.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r4B03)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r4B03.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      expect(changedShare(fixed, render(pattern, 120, 80, undefined, { seed: 6937 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 120, 80, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 120, 80, DEFAULTS[pattern.name], { ...oneColour, seed: 6937 }).data;
      expect(changedShare(layout, other)).toBeGreaterThan(0.05);
    });

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('stays readable with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      const drawn = changedShare(data, filledWith(data, commonest(data)));
      expect(drawn).toBeGreaterThan(0.1);
      expect(drawn).toBeLessThan(0.97);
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
