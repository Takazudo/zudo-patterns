/**
 * Regression test for lehariya-waves canvas coverage.
 * Issue pgen#3125: the lower-left ~46% was blank (solid bg) because the anti-diagonal
 * sweep bounds used ±amplitude instead of -(height+amplitude)..+(width+amplitude).
 *
 * This test asserts that both square and non-square renders have high coverage
 * — meaning the lower-left triangle is no longer blank.
 */
import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
} from '@takazudo/zudo-patterns-sdk';
import { lehariyaWaves } from '../lehariya-waves.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: [
    '#ffffff', '#222222', '#444444', '#666666',
    '#888888', '#aaaaaa', '#cccccc', '#eeeeee',
  ],
};

/** Parse "#rrggbb" → [r, g, b] so bg check stays in sync with STUB_SCHEME. */
function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

const [bgR, bgG, bgB] = hexToRgb(STUB_SCHEME.palette[0]);

interface PixelRegion {
  xStart: number;
  xEnd: number;
  yStart: number;
  yEnd: number;
}

/**
 * Renders the pattern and returns the fraction of pixels (0..1) in the given
 * region that differ from the background colour.
 * Default region = entire canvas.
 */
function measureCoverage(
  width: number,
  height: number,
  seed = 42,
  region?: PixelRegion,
): number {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  lehariyaWaves.generate(ctx, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme: STUB_SCHEME,
  });
  const data = (ctx.getImageData(0, 0, width, height).data as unknown) as Uint8ClampedArray;
  const { xStart = 0, xEnd = width, yStart = 0, yEnd = height } = region ?? {};
  let nonBg = 0;
  let total = 0;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const i = (y * width + x) * 4;
      if (data[i] !== bgR || data[i + 1] !== bgG || data[i + 2] !== bgB) nonBg++;
      total++;
    }
  }
  return nonBg / total;
}

describe('lehariya-waves coverage regression (#3125)', () => {
  it('256×256: overall coverage > 60%', () => {
    const cov = measureCoverage(256, 256);
    expect(cov).toBeGreaterThan(0.6);
  });

  it('256×256: lower-left quadrant coverage > 30%', () => {
    // Before the fix this was ~0% (entirely blank)
    const cov = measureCoverage(256, 256, 42, {
      xStart: 0, xEnd: 128, yStart: 128, yEnd: 256,
    });
    expect(cov).toBeGreaterThan(0.3);
  });

  it('400×240 (non-square): overall coverage > 60%', () => {
    const cov = measureCoverage(400, 240);
    expect(cov).toBeGreaterThan(0.6);
  });

  it('400×240 (non-square): lower-left quadrant coverage > 30%', () => {
    const cov = measureCoverage(400, 240, 42, {
      xStart: 0, xEnd: 200, yStart: 120, yEnd: 240,
    });
    expect(cov).toBeGreaterThan(0.3);
  });
});
