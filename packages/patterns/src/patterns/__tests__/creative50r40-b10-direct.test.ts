import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { creative50r40B10 } from '../registry/creative50r40-b10.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'pendulum-sand-interrupts': { swingAngle: 50, stoneRadius: 10, granularity: 1 },
  'retroreflector-canyons': { ridgeTilt: -8, beamOffset: 5, granularity: 1 },
  'planet-transit-ledger': { transitTilt: -12, dipWidth: 24, granularity: 1 },
  'telescope-flock-insets': { zoomRatio: 2, flockPitch: 14, granularity: 1 },
  'horizon-mirage-ferries': { liftHeight: 28, smearSpan: 14, granularity: 1 },
};
const CONTROL_CHANGES: Record<string, ParamMap> = {
  'pendulum-sand-interrupts': { swingAngle: 32, stoneRadius: 6, granularity: 1.8 },
  'retroreflector-canyons': { ridgeTilt: -18, beamOffset: -12, granularity: 1.8 },
  'planet-transit-ledger': { transitTilt: -25, dipWidth: 12, granularity: 1.8 },
  'telescope-flock-insets': { zoomRatio: 1.45, flockPitch: -26, granularity: 1.8 },
  'horizon-mirage-ferries': { liftHeight: 20, smearSpan: 4, granularity: 1.8 },
};
const FULL: ColorScheme = {
  id: 'test:full',
  name: 'Full palette',
  palette: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};
const ONE_FOREGROUND_LIGHT: ColorScheme = {
  id: 'test:one-light',
  name: 'One, light',
  palette: ['#f7f1e5', '#23395b'],
};
const ONE_FOREGROUND_DARK: ColorScheme = {
  id: 'test:one-dark',
  name: 'One, dark',
  palette: ['#161a26', '#f0bb58'],
};

function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params: ParamMap | undefined = DEFAULTS[pattern.name],
  {
    scheme = FULL,
    seed = 7037,
    oversample = 1,
  }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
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

const hex = (rgb: Uint8ClampedArray) => `#${[...rgb].map((part) => part.toString(16).padStart(2, '0')).join('')}`;

function changedShare(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (delta > 8) changed++;
  }
  return changed / (a.length / 4);
}

describe('creative50r40-b10 direct pattern contract', () => {
  it('exports the five patterns in registry order', () => {
    expect(creative50r40B10.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r40B10)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r40B10.filter((other) => other.description === pattern.description)).toHaveLength(1);
    });

    it('declares the documented controls and the standard granularity slider', () => {
      const defs = pattern.paramDefs ?? [];
      expect(Object.fromEntries(defs.map((def) => [def.key, def.defaultValue]))).toEqual(DEFAULTS[pattern.name]);
      expect(defs.find((def) => def.key === 'granularity')).toMatchObject({
        min: 0.8,
        max: 5,
        step: 0.05,
        granularity: true,
      });
    });

    it('draws the same picture for the same seed and another one for another seed', () => {
      const first = render(pattern, 120, 80, undefined).data;
      expect(changedShare(first, render(pattern, 120, 80, undefined).data)).toBe(0);
      const fixed = render(pattern, 120, 80).data;
      expect(changedShare(fixed, render(pattern, 120, 80, undefined, { seed: 7038 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 120, 80, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 120, 80, DEFAULTS[pattern.name], { ...oneColour, seed: 7038 }).data;
      expect(changedShare(layout, other)).toBeGreaterThan(0.05);
    });

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('stays readable with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      const colors = Array.from({ length: data.length / 4 }, (_, i) => hex(data.subarray(i * 4, i * 4 + 3)));
      const readable = scheme.palette.map((ground) => {
        const contrasts = colors.map((color) => contrastRatio(color, ground));
        const ofFrame = (test: (contrast: number) => boolean) => contrasts.filter(test).length / contrasts.length;
        return Math.min(
          ofFrame((contrast) => contrast >= 3),
          ofFrame((contrast) => contrast < 2),
        );
      });
      expect(Math.max(...readable)).toBeGreaterThan(0.1);
    });

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))(
      'changes with %s alone and draws as many numbers',
      (key, value) => {
        const base = render(pattern, 160, 100);
        const changed = render(pattern, 160, 100, { ...DEFAULTS[pattern.name], [key]: value });
        expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
        expect(changed.draws).toBe(base.draws);
      },
    );

    it.each([42, 137, 2027])('repeats every RGBA byte at seed %i', (seed) => {
      const direct = render(pattern, 400, 400, {}, { seed });
      const again = render(pattern, 400, 400, {}, { seed });
      expect(Buffer.from(direct.data).equals(Buffer.from(again.data))).toBe(true);
    });
    it('shows the same middle with the mul law before registry integration', () => {
      const direct = render(pattern, 400, 400);
      const expanded = render(pattern, 400, 400, { ...DEFAULTS[pattern.name], granularity: 3 }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
    it('keeps ink and ground at the range limits and with repeated colours', () => {
      for (const [width, height, end] of [
        [300, 200, 'min'],
        [120, 90, 'max'],
        [64, 64, 'max'],
      ] as const) {
        const params = Object.fromEntries(
          (pattern.paramDefs ?? []).map((d) => [d.key, d.type === 'slider' ? d[end] : d.defaultValue]),
        );
        for (const palette of [
          ['#ffffff', '#ffffff'],
          ['#111111', '#111111', '#111111'],
          ['#bbccee', '#224477', '#224477'],
        ]) {
          const { data } = render(pattern, width, height, params, { scheme: { ...FULL, palette } });
          const pixels = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
          const counts = new Map<number, number>();
          for (const pixel of pixels) counts.set(pixel, (counts.get(pixel) ?? 0) + 1);
          expect(counts.size).toBeGreaterThan(3);
          expect(Math.max(...counts.values()) / pixels.length).toBeLessThan(0.93);
          expect(data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
        }
      }
    });
  });
});
