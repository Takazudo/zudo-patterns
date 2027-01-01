import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { creative50r40B01 } from '../registry/creative50r40-b01.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'buttonhole-viaduct': { archSpan: 74, stitchPitch: 9, granularity: 1 },
  'bobbin-courtyard': { courtSize: 44, threadSlack: 15, granularity: 1 },
  'dart-fold-topography': { dartAngle: 46, contourGap: 9, granularity: 1 },
  'shuttle-lace-junction': { loopSize: 35, knotSpacing: 7, granularity: 1 },
  'patch-pocket-orbits': { pocketTilt: 6, orbitTilt: -20, granularity: 1 },
};

const CONTROL_CHANGES: Record<string, ParamMap> = {
  'buttonhole-viaduct': { archSpan: 58, stitchPitch: 6, granularity: 1.8 },
  'bobbin-courtyard': { courtSize: 32, threadSlack: 4, granularity: 1.8 },
  'dart-fold-topography': { dartAngle: 30, contourGap: 6, granularity: 1.8 },
  'shuttle-lace-junction': { loopSize: 27, knotSpacing: 5, granularity: 1.8 },
  'patch-pocket-orbits': { pocketTilt: -18, orbitTilt: -36, granularity: 1.8 },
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

describe('creative50r40-b01 direct pattern contract', () => {
  it('exports the five patterns in registry order', () => {
    expect(creative50r40B01.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r40B01)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r40B01.filter((other) => other.description === pattern.description)).toHaveLength(1);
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

    it('repeats every byte and changes composition with a fixed pair of colours', () => {
      const params = DEFAULTS[pattern.name];
      const runs = [42, 137, 2027].map((seed) => {
        const draw = () => render(pattern, 300, 200, params, { scheme: ONE_FOREGROUND_LIGHT, seed }).data;
        const data = draw();
        expect(Buffer.from(data).equals(Buffer.from(draw()))).toBe(true);
        return data;
      });
      for (let i = 0; i < runs.length; i++) {
        expect(changedShare(runs[i], runs[(i + 1) % runs.length])).toBeGreaterThan(0.05);
      }
    });

    it('keeps visible marks at both ends and on repeated colours', () => {
      for (const end of ['min', 'max'] as const) {
        const params = Object.fromEntries(
          (pattern.paramDefs ?? []).flatMap((def) => (def.type === 'slider' ? [[def.key, def[end]]] : [])),
        );
        for (const [w, h] of [
          [300, 200],
          [120, 90],
          [64, 64],
        ]) {
          for (const palette of [['#ffffff', '#ffffff'], ['#404040', '#404040', '#404040'], FULL.palette]) {
            const { data } = render(pattern, w, h, params, { scheme: { ...FULL, palette } });
            const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
            expect(new Set(pixels).size).toBeGreaterThan(3);
            expect(pixels.every((pixel) => pixel >>> 24 === 255)).toBe(true);
            expect(pixels.filter((pixel) => pixel !== pixels[0]).length).toBeGreaterThan(pixels.length * 0.05);
          }
        }
      }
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
        const base = render(pattern, 320, 200);
        const changed = render(pattern, 320, 200, { ...DEFAULTS[pattern.name], [key]: value });
        expect(changedShare(base.data, changed.data)).toBeGreaterThan(0.005);
        expect(changed.draws).toBe(base.draws);
      },
    );

    it('shows the same middle on an expanded canvas', () => {
      // Plane units use the short side divided by granularity (mul).
      const direct = render(pattern, 400, 400);
      const expanded = render(pattern, 400, 400, { ...DEFAULTS[pattern.name], granularity: 3 }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});
