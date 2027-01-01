import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import {
  COLOR_SCHEMES,
  contrastRatio,
  createRandom,
  withPatternRenderContext,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { creative50r40B03 } from '../registry/creative50r40-b03.js';

type ParamMap = Record<string, number>;

const DEFAULTS: Record<string, ParamMap> = {
  'tram-ticket-estuary': { punchRadius: 7, forkCount: 3, granularity: 1 },
  'postbox-periscopes': { tubeHeight: 31, windowTilt: 12, granularity: 1 },
  'awning-waterfall-block': { dropHeight: 30, awningSlope: 20, granularity: 1 },
  'manhole-planetarium': { slotCount: 5, lidShift: 30, granularity: 1 },
  'bicycle-spoke-anamorphs': { axleSpan: 47, curlDepth: 12, granularity: 1 },
};
const CONTROL_CHANGES: Record<string, ParamMap> = {
  'tram-ticket-estuary': { punchRadius: 4, forkCount: 2, granularity: 1.8 },
  'postbox-periscopes': { tubeHeight: 22, windowTilt: -32, granularity: 1.8 },
  'awning-waterfall-block': { dropHeight: 20, awningSlope: 12, granularity: 1.8 },
  'manhole-planetarium': { slotCount: 3, lidShift: 12, granularity: 1.8 },
  'bicycle-spoke-anamorphs': { axleSpan: 39, curlDepth: 6, granularity: 1.8 },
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
  pattern.generate(ctx, withPatternRenderContext(options, oversample));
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

describe('creative50r40-b03 direct pattern contract', () => {
  it('exports the five patterns in registry order', () => {
    expect(creative50r40B03.map((pattern) => pattern.name)).toEqual(Object.keys(DEFAULTS));
  });

  describe.each(creative50r40B03)('$name', (pattern) => {
    it('is a static pattern with a unique, searchable description', () => {
      expect(pattern.animatable).toBeUndefined();
      expect(pattern.gpu).toBeUndefined();
      expect(pattern.perfScore).toBeUndefined();
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(creative50r40B03.filter((other) => other.description === pattern.description)).toHaveLength(1);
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
      for (const seed of [42, 137, 2027]) {
        const first = render(pattern, 300, 158, undefined, { seed }).data;
        expect(Buffer.from(first).equals(Buffer.from(render(pattern, 300, 158, undefined, { seed }).data))).toBe(
          true,
        );
      }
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

    it('keeps opaque, distinct areas at both slider ends, even with duplicate colours', () => {
      for (const end of ['min', 'max'] as const) {
        const params = Object.fromEntries(
          (pattern.paramDefs ?? []).flatMap((d) => (d.type === 'slider' ? [[d.key, d[end]]] : [])),
        );
        for (const [width, height] of [
          [300, 200],
          [120, 90],
          [64, 64],
        ]) {
          for (const palette of [['#ffffff', '#ffffff'], ['#444444', '#444444', '#444444'], FULL.palette]) {
            const { data } = render(pattern, width, height, params, { scheme: { ...FULL, palette } });
            const counts = new Map<number, number>();
            for (const pixel of new Uint32Array(data.buffer, data.byteOffset, data.length / 4))
              counts.set(pixel, (counts.get(pixel) ?? 0) + 1);
            expect(data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
            expect(counts.size).toBeGreaterThan(2);
            expect(Math.max(...counts.values()) / (width * height)).toBeLessThan(0.93);
          }
        }
      }
    });
    it('shows the same middle on an expanded canvas', () => {
      // The centered plane uses short side / granularity (mul).
      const small = render(pattern, 120, 80);
      const enlarged = render(pattern, 120, 80, { ...DEFAULTS[pattern.name], granularity: 3 }, { oversample: 3 });
      expect(changedShare(small.data, enlarged.data)).toBeLessThan(0.01);
      const direct = render(pattern, 400, 400);
      const granularity = 3;
      const expanded = render(pattern, 400, 400, { ...DEFAULTS[pattern.name], granularity }, { oversample: 3 });
      expect(changedShare(direct.data, expanded.data)).toBeLessThan(0.01);
    });
  });
});

describe('tram ticket culling on long banners', () => {
  it.each([42, 137, 2027])('keeps ticket work proportional to visible area for seed %i', (seed) => {
    const tickets = (width: number, height: number) => {
      const ctx = createCanvas(width, height).getContext('2d') as unknown as CanvasRenderingContext2D;
      const translate = ctx.translate.bind(ctx);
      let count = 0;
      ctx.translate = (x, y) => {
        count++;
        translate(x, y);
      };
      creative50r40B03[0].generate(ctx, {
        width, height, rand: createRandom(seed), colorScheme: COLOR_SCHEMES[0],
        params: { punchRadius: 7, forkCount: 3, granularity: 4 },
      });
      // One translation centers the drawing, then one per detailed ticket.
      return count - 1;
    };
    for (const tall of [false, true]) {
      const count = (length: number) => tall ? tickets(200, length) : tickets(length, 200);
      const short = count(3000);
      expect(short).toBeGreaterThan(0);
      expect(count(12000)).toBeLessThan(short * 4.5);
    }
  });
});
