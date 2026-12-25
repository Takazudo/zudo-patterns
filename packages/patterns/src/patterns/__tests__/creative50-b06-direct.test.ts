import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { creative50B06 } from '../registry/creative50-b06.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'sports-court-lines': { courtScale: 100, lineWidth: 9, overlap: 0.7, granularity: 1 },
  'pool-lane-swimmers': { laneWidth: 25, swimmers: 0.7, ripples: 0.6, granularity: 1 },
  'beach-day-overhead': { crowd: 0.7, surfLine: 0.3, towelMix: 0.7, granularity: 1 },
  'parking-lot-overhead': { bayAngle: 65, occupancy: 0.65, carMix: 0.7, granularity: 1 },
  'cutaway-house-rooms': { roomSize: 27, clutter: 0.75, stairs: 0.65, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'sports-court-lines': { courtScale: 140, lineWidth: 16, overlap: 1, granularity: 1.8 },
  'pool-lane-swimmers': { laneWidth: 34, swimmers: 1, ripples: 1, granularity: 1.8 },
  'beach-day-overhead': { crowd: 1, surfLine: 0.5, towelMix: 0.2, granularity: 1.8 },
  'parking-lot-overhead': { bayAngle: 90, occupancy: 0.95, carMix: 0.2, granularity: 1.8 },
  'cutaway-house-rooms': { roomSize: 34, clutter: 0.3, stairs: 1, granularity: 1.8 },
};

/** Granularity that shows the same middle on a canvas three times as large: `mul` patterns zoom, `none` ones do not. */
const EXPANDED_GRANULARITY: Record<string, number> = {
  'sports-court-lines': 3,
  'pool-lane-swimmers': 3,
  'beach-day-overhead': 3,
  'parking-lot-overhead': 3,
  'cutaway-house-rooms': 1,
};

const FULL: ColorScheme = {
  id: 'test:full',
  name: 'Full palette',
  palette: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};
const ONE_FOREGROUND_LIGHT: ColorScheme = { id: 'test:one-light', name: 'One, light', palette: ['#f7f1e5', '#23395b'] };
const ONE_FOREGROUND_DARK: ColorScheme = { id: 'test:one-dark', name: 'One, dark', palette: ['#161a26', '#f0bb58'] };
const GREY_LIGHT: ColorScheme = {
  id: 'test:grey-light',
  name: 'Grey, light',
  palette: ['#fafafa', '#111111', '#333333', '#555555', '#777777', '#999999', '#bbbbbb', '#dddddd'],
};
const GREY_DARK: ColorScheme = {
  id: 'test:grey-dark',
  name: 'Grey, dark',
  palette: ['#1a1a1a', '#f2f2f2', '#cfcfcf', '#a8a8a8', '#808080', '#606060', '#484848', '#dcdcdc'],
};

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
  // The unknown name passes the scale on without a compensation law, so this holds before and after registration.
  pattern.generate(ctx, withOversampleCompensation(options, pattern.paramDefs ?? [], 'test:unregistered', oversample));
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

describe('creative50-b06 direct pattern contract', () => {
  it('exports the five patterns in issue order', () => {
    expect(creative50B06.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50B06)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50B06.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      // These scenes fill the frame, so look for contrast inside the picture instead of bare paper.
      const levels = new Set<number>();
      for (let i = 0; i < data.length; i += 4) levels.add((data[i] + data[i + 1] + data[i + 2]) >> 5);
      expect(levels.size).toBeGreaterThan(6);
    });

    it.each([GREY_LIGHT, GREY_DARK])('stays grey, people included, with $name', (scheme) => {
      let strongest = 0;
      for (let seed = 1; seed <= 6; seed++) {
        const { data } = render(pattern, 300, 200, { ...DEFAULTS[pattern.name], granularity: 1.8 }, { scheme, seed });
        for (let i = 0; i < data.length; i += 4) {
          strongest = Math.max(strongest, Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]));
        }
      }
      expect(strongest).toBeLessThanOrEqual(8);
    });

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))('changes with %s alone and draws as many numbers', (key, value) => {
      const base = render(pattern, 160, 100);
      const changed = render(pattern, 160, 100, { ...DEFAULTS[pattern.name], [key]: value });
      expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
      expect(changed.draws).toBe(base.draws);
    });

    it('keeps its subject in a small picture with every slider at its minimum', () => {
      const minimum = Object.fromEntries((pattern.paramDefs ?? []).map((def) => [def.key, def.type === 'slider' ? def.min : 0]));
      for (let seed = 1; seed <= 6; seed++) {
        const { data } = render(pattern, 300, 200, minimum, { seed });
        const paper = new Uint8ClampedArray(data.length);
        for (let i = 0; i < paper.length; i += 4) paper.set([0xf7, 0xf1, 0xe5, 255], i);
        expect(changedShare(data, paper)).toBeGreaterThan(0.03);
      }
    });

    it('survives repeated palette colours and granularity 5', () => {
      const same: ColorScheme = { id: 'test:same', name: 'Same', palette: ['#777777', '#777777', '#777777'] };
      const mixed: ColorScheme = { id: 'test:mixed', name: 'Mixed', palette: ['#ffffff', '#ffffff', '#ff0000', '#ff0000', '#ffffff'] };
      for (const scheme of [same, mixed]) {
        expect(() => render(pattern, 160, 100, { ...DEFAULTS[pattern.name], granularity: 5 }, { scheme })).not.toThrow();
      }
    });

    it('shows the same middle on an expanded canvas', () => {
      const direct = render(pattern, 120, 80);
      const expanded = render(pattern, 120, 80, { ...DEFAULTS[pattern.name], granularity: EXPANDED_GRANULARITY[pattern.name] }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});
