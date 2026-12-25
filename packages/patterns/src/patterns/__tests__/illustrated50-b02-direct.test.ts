import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { illustrated50B02 } from '../registry/illustrated50-b02.js';

/** Each pattern's own controls: the default, and a value that has to look different. */
const CONTROLS: Record<string, Record<string, [defaultValue: number, changed: number]>> = {
  'crayon-scribble-blocks': {
    blockSize: [1, 0.7],
    pressure: [0.6, 0.2],
    overshoot: [0.4, 1],
  },
  'chalkboard-doodles': {
    density: [0.85, 0.4],
    chalkBreakup: [0.45, 0.95],
    doodleMix: [0, 2],
  },
  'one-line-faces': {
    faceSize: [1, 0.7],
    lineWeight: [1, 2.2],
    looseness: [0.25, 1],
  },
  'pencil-hatch-patches': {
    patchSize: [1, 0.6],
    strokeGap: [1.1, 2],
    angleSpread: [0.8, 0.1],
  },
  'marker-swipe-overlaps': {
    swipeWidth: [1, 0.6],
    overlap: [0.6, 0.05],
    streak: [0.45, 1],
  },
};

const FULL = ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'];
const LIGHT_TWO = ['#f7f1e5', '#23395b'];
const DARK_TWO = ['#161a26', '#f0bb58'];

interface RenderInput {
  width?: number;
  height?: number;
  palette?: string[];
  seed?: number;
  params?: Record<string, number>;
}

function defaults(pattern: PatternGenerator): Record<string, number> {
  return Object.fromEntries((pattern.paramDefs ?? []).map((def) => [def.key, def.defaultValue]));
}

function render(pattern: PatternGenerator, input: RenderInput = {}): { pixels: Buffer; draws: number } {
  const { width = 240, height = 160, palette = FULL, seed = 4976, params = defaults(pattern) } = input;
  const canvas = createCanvas(width, height);
  const random = createRandom(seed);
  let draws = 0;
  pattern.generate(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, {
    width,
    height,
    rand: () => {
      draws++;
      return random();
    },
    colorScheme: { id: 'test:illustrated', name: 'Illustrated', palette },
    params,
  });
  return { pixels: Buffer.from(canvas.getContext('2d').getImageData(0, 0, width, height).data), draws };
}

function changedShare(a: Buffer, b: Buffer): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) changed++;
  }
  return changed / (a.length / 4);
}

function paintedShare(pixels: Buffer): number {
  return changedShare(pixels, blank(pixels));
}

/** The same picture with nothing but its background, read from the palette's first colour. */
function blank(pixels: Buffer, background = FULL[0]): Buffer {
  const channels = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16));
  return Buffer.from(pixels.map((_, i) => channels[i % 4] ?? 255));
}

describe('illustrated50-b02 direct pattern contract', () => {
  it('exports the batch in issue order with unique searchable metadata', () => {
    expect(illustrated50B02.map((pattern) => pattern.name)).toEqual(Object.keys(CONTROLS));
    expect(new Set(illustrated50B02.map((pattern) => pattern.displayName)).size).toBe(illustrated50B02.length);
    for (const pattern of illustrated50B02) {
      expect(pattern.displayName.length).toBeLessThanOrEqual(100);
      expect(pattern.description.length).toBeGreaterThan(40);
      expect(pattern.description.length).toBeLessThanOrEqual(300);
      expect(pattern.animatable ?? pattern.gpu ?? pattern.perfScore).toBeUndefined();
    }
  });

  describe.each(illustrated50B02)('$name', (pattern) => {
    const controls = CONTROLS[pattern.name];

    it('declares its own controls and the canonical granularity', () => {
      const own = Object.fromEntries(Object.entries(controls).map(([key, [value]]) => [key, value]));
      expect(defaults(pattern)).toEqual({ ...own, granularity: 1 });
      expect(pattern.paramDefs?.find((def) => def.key === 'granularity')).toMatchObject({
        max: 5,
        step: 0.05,
        granularity: true,
      });
    });

    it('repeats exactly for a seed and rearranges for another one', () => {
      const seeded = { params: {} };
      expect(render(pattern, seeded).pixels.equals(render(pattern, seeded).pixels)).toBe(true);
      const one = render(pattern, { palette: LIGHT_TWO, seed: 1 }).pixels;
      const two = render(pattern, { palette: LIGHT_TWO, seed: 2 }).pixels;
      expect(changedShare(one, two)).toBeGreaterThan(0.05);
    });

    it('paints an opaque picture on light and dark paper with a single colour', () => {
      for (const palette of [LIGHT_TWO, DARK_TWO]) {
        const { pixels } = render(pattern, { palette });
        expect(pixels.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true);
        const share = changedShare(pixels, blank(pixels, palette[0]));
        expect(share).toBeGreaterThan(0.04);
        expect(share).toBeLessThan(0.97);
      }
    });

    it('never shows bare paper, however far it is zoomed in', () => {
      for (let seed = 1; seed <= 12; seed++) {
        const params = { ...defaults(pattern), granularity: 0.2 };
        expect(paintedShare(render(pattern, { params, seed, width: 160, height: 160 }).pixels), `seed ${seed}`).toBeGreaterThan(0);
      }
    });

    it('shows more of the same arrangement on a larger canvas', () => {
      const small = render(pattern, { width: 160, height: 160 }).pixels;
      const wide = render(pattern, { width: 320, height: 160 }).pixels;
      const middle = Buffer.alloc(small.length);
      for (let y = 0; y < 160; y++) wide.copy(middle, y * 160 * 4, (y * 320 + 80) * 4, (y * 320 + 240) * 4);
      expect(changedShare(small, middle)).toBeLessThan(0.02);
    });

    it.each(Object.entries(controls))('%s changes the picture and not the random stream', (key, [, changed]) => {
      const before = render(pattern);
      const after = render(pattern, { params: { ...defaults(pattern), [key]: changed } });
      expect(changedShare(before.pixels, after.pixels)).toBeGreaterThan(0.01);
      expect(after.draws).toBe(before.draws);
    });
  });
});
