import { describe, expect, it } from 'vitest';
import { createCanvas } from 'canvas';
import { createRandom, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { STUB_SCHEME } from './_smoke-utils.js';
import { getSmokeChunk, resolveSmokePatterns } from './smoke-chunk-manifest.js';

// node-canvas does not expose Path2D. A tiny recording-compatible surface is
// enough for the CPU paths exercised by this smoke sweep.
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  class StubPath2D {
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    closePath() {}
  }
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}
const SIZE = 64;

function render(pattern: PatternGenerator): ReturnType<typeof createCanvas> {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width: SIZE,
    height: SIZE,
    rand: createRandom(42),
    colorScheme: STUB_SCHEME,
  });
  return canvas;
}

function hasVisiblePixels(canvas: ReturnType<typeof createCanvas>): boolean {
  const data = canvas.getContext('2d').getImageData(0, 0, SIZE, SIZE).data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0 || data[i + 3] !== 0) return true;
  }
  return false;
}

/** Register one manifest assignment as a Vitest describe tree. */
export function runSmokeChunk(fileName: string): void {
  const chunk = getSmokeChunk(fileName);
  const patterns = resolveSmokePatterns(chunk);
  describe(`${fileName} registry smoke`, () => {
    for (const pattern of patterns) {
      describe(pattern.name, () => {
        it('renders at 64×64 without throwing and leaves visible output', () => {
          let canvas: ReturnType<typeof createCanvas> | undefined;
          expect(() => {
            canvas = render(pattern);
          }).not.toThrow();
          expect(hasVisiblePixels(canvas!)).toBe(true);
        });
      });
    }
  });
}
