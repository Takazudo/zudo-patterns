import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { waveSineBands } from '../wave-sine-bands.js';

const SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: ['#101010', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#ffffff'],
};

const WIDTH = 1200;
const HEIGHT = 800;
const BOUNDS_WIDTH = 400;
const BOUNDS_HEIGHT = 240;

const CASES = [
  {
    label: 'minimum slider values',
    params: { bandCount: 4, amplitude: 0.05, frequency: 1, granularity: 0.2 },
  },
  {
    label: 'maximum slider values',
    params: { bandCount: 16, amplitude: 0.5, frequency: 6, granularity: 5 },
  },
] as const;

function render(
  width: number,
  height: number,
  params: Record<string, number>,
): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const options: PatternOptions = {
    width,
    height,
    rand: createRandom(42),
    colorScheme: SCHEME,
    params,
  };

  waveSineBands.generate(ctx, options);
  return new Uint8Array(canvas.toBuffer('raw'));
}

function firstByteMismatch(left: Uint8Array, right: Uint8Array): string {
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) {
    if (left[i] !== right[i]) {
      return `first mismatch at byte ${i}: ${left[i]} !== ${right[i]} (lengths ${left.length}, ${right.length})`;
    }
  }
  return `lengths differ: ${left.length} !== ${right.length}`;
}

function visibleColorCount(pixels: Uint8Array, width: number, height: number): number {
  const colors = new Set<string>();
  const x = Math.floor(width / 2);
  for (let y = 0; y < height; y++) {
    const i = (y * width + x) * 4;
    const r = pixels[i]!;
    const g = pixels[i + 1]!;
    const b = pixels[i + 2]!;
    if (r !== 16 || g !== 16 || b !== 16) colors.add(`${r},${g},${b}`);
  }
  return colors.size;
}

describe('wave-sine-bands pixel regression (#6355)', () => {
  it.each(CASES)('shows multiple palette bands at $label', ({ params }) => {
    const pixels = render(BOUNDS_WIDTH, BOUNDS_HEIGHT, params);

    expect(visibleColorCount(pixels, BOUNDS_WIDTH, BOUNDS_HEIGHT)).toBeGreaterThan(1);
  });

  it('shows multiple bands deterministically at the reported 1200×800 defaults', () => {
    const params = { bandCount: 8, amplitude: 0.25, frequency: 3, granularity: 1 };
    const first = render(WIDTH, HEIGHT, params);
    const second = render(WIDTH, HEIGHT, params);

    expect(visibleColorCount(first, WIDTH, HEIGHT)).toBeGreaterThan(1);
    const order = Buffer.compare(first, second);
    expect(order, order === 0 ? 'pixel bytes' : firstByteMismatch(first, second)).toBe(0);
  });
});
