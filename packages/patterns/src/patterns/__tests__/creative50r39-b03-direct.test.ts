import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { contrastRatio, createRandom, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { creative50r39B03 } from '../registry/creative50r39-b03.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'reed-valve-orchard': { forkAngle: 41, valveWidth: 13, granularity: 1 },
  'ginkgo-frost-eddies': { fanSpan: 121, forkReach: 24, granularity: 1 },
  'burdock-hook-exchange': { hookReach: 14, spurCount: 16, granularity: 1 },
  'moss-stair-cutaway': { sliceTilt: 21, rootDepth: 21, granularity: 1 },
  'orchid-luggage-scale': { loadTilt: 13, pouchSize: 1, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'reed-valve-orchard': { forkAngle: 29, valveWidth: 8, granularity: 1.8 },
  'ginkgo-frost-eddies': { fanSpan: 90, forkReach: 12, granularity: 1.8 },
  'burdock-hook-exchange': { hookReach: 8, spurCount: 10, granularity: 1.8 },
  'moss-stair-cutaway': { sliceTilt: 10, rootDepth: 12, granularity: 1.8 },
  'orchid-luggage-scale': { loadTilt: 5, pouchSize: 0.78, granularity: 1.8 },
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
  { scheme = FULL, seed = 7037, oversample = 1 }: { scheme?: ColorScheme; seed?: number; oversample?: number } = {},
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

describe('creative50r39-b03 direct pattern contract', () => {
  it('exports the five patterns in registry order', () => {
    expect(creative50r39B03.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r39B03)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r39B03.filter((other) => other.description === pattern.description)).toHaveLength(1);
    });

    it('declares the documented controls and the standard granularity slider', () => {
      const defs = pattern.paramDefs ?? [];
      expect(Object.fromEntries(defs.map((def) => [def.key, def.defaultValue]))).toEqual(DEFAULTS[pattern.name]);
      expect(defs.find((def) => def.key === 'granularity')).toMatchObject({ min: 0.8, max: 5, step: 0.05, granularity: true });
    });

    it('draws the same picture for the same seed and another one for another seed', () => {
      const first = render(pattern, 300, 200).data;
      expect(Buffer.from(first).equals(Buffer.from(render(pattern, 300, 200).data))).toBe(true);
      const fixed = render(pattern, 300, 200).data;
      expect(changedShare(fixed, render(pattern, 300, 200, undefined, { seed: 7038 }).data)).toBeGreaterThan(0.05);
      const oneColour = { scheme: ONE_FOREGROUND_LIGHT };
      const layout = render(pattern, 300, 200, DEFAULTS[pattern.name], oneColour).data;
      const other = render(pattern, 300, 200, DEFAULTS[pattern.name], { ...oneColour, seed: 7038 }).data;
      expect(changedShare(layout, other)).toBeGreaterThan(0.05);
    });

    it.each([ONE_FOREGROUND_LIGHT, ONE_FOREGROUND_DARK])('stays readable with $name', (scheme) => {
      const { data } = render(pattern, 160, 90, DEFAULTS[pattern.name], { scheme });
      const colors = Array.from({ length: data.length / 4 }, (_, i) => hex(data.subarray(i * 4, i * 4 + 3)));
      const readable = scheme.palette.map((ground) => {
        const contrasts = colors.map((color) => contrastRatio(color, ground));
        const ofFrame = (test: (contrast: number) => boolean) => contrasts.filter(test).length / contrasts.length;
        return Math.min(ofFrame((contrast) => contrast >= 3), ofFrame((contrast) => contrast < 2));
      });
      expect(Math.max(...readable)).toBeGreaterThan(0.1);
    });

    it.each(Object.entries(CONTROL_CHANGES[pattern.name]))('changes with %s alone and draws as many numbers', (key, value) => {
      const base = render(pattern, 400, 400);
      const changed = render(pattern, 400, 400, { ...DEFAULTS[pattern.name], [key]: value });
      expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
      expect(changed.draws).toBe(base.draws);
    });

    it('keeps an opaque drawing at extremes, even on a collapsed palette', () => {
      for (const end of ['min', 'max'] as const) {
        const params = Object.fromEntries((pattern.paramDefs ?? []).flatMap(def =>
          def.type === 'slider' ? [[def.key, def[end]]] : []));
        for (const [w, h] of [[300, 200], [120, 90], [64, 64]]) {
          for (const palette of [['#ffffff', '#ffffff'], ['#585858', '#585858', '#585858']]) {
            const { data } = render(pattern, w, h, params, { scheme: { ...FULL, palette } });
            const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
            expect(new Set(pixels).size).toBeGreaterThan(4);
            expect(data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
          }
        }
      }
    });

    it('shows the same middle on an expanded canvas', () => {
      // All five use a centre-origin plane with unit proportional to short side / granularity.
      const direct = render(pattern, 400, 400);
      const expanded = render(pattern, 400, 400, { ...DEFAULTS[pattern.name], granularity: 3 }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});
