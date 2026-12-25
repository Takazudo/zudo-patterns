/**
 * F2a safety sweep verification — every registered pattern must render
 * against a 2-color scheme without throwing and must produce non-empty
 * canvas output.
 *
 * This guards the variable-length palette invariant: with the palette type
 * widened to string[] (length >= 2), patterns that previously assumed a
 * fixed 8-tuple must continue to work when a user supplies a 2-color
 * scheme. The sweep replaced direct `palette[N]` reads with
 * `paletteAt(scheme, N)`, which wraps modulo and never throws.
 */

import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import { createRandom, type ColorScheme, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { patternRegistry } from '../src/patterns/index.js';

// node-canvas does not expose a global Path2D. The guilloche pattern uses it
// for batched stroke calls (browser-only fast-path). Polyfill a minimal
// no-op subset so the safety sweep can still observe whether the *palette
// access* paths throw — the pattern's drawing output is not under test here.
type PathOp =
  | { fn: 'moveTo' | 'lineTo'; args: [number, number] }
  | { fn: 'bezierCurveTo'; args: [number, number, number, number, number, number] }
  | { fn: 'quadraticCurveTo'; args: [number, number, number, number] }
  | { fn: 'closePath'; args: [] };

class StubPath2D {
  ops: PathOp[] = [];
  moveTo(x: number, y: number) { this.ops.push({ fn: 'moveTo', args: [x, y] }); }
  lineTo(x: number, y: number) { this.ops.push({ fn: 'lineTo', args: [x, y] }); }
  bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number) {
    this.ops.push({ fn: 'bezierCurveTo', args: [a, b, c, d, e, f] });
  }
  quadraticCurveTo(a: number, b: number, c: number, d: number) {
    this.ops.push({ fn: 'quadraticCurveTo', args: [a, b, c, d] });
  }
  closePath() { this.ops.push({ fn: 'closePath', args: [] }); }
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const TWO_COLOR_SCHEME: ColorScheme = {
  id: 'builtin:test-2',
  name: 'Test 2',
  palette: ['#000000', '#ffffff'],
};

function makeOptions(scheme: ColorScheme): PatternOptions {
  return {
    width: 64,
    height: 64,
    rand: createRandom(42),
    colorScheme: scheme,
    zoom: 1,
  };
}

/** Returns true when at least one pixel differs from fully transparent black. */
function isCanvasNonEmpty(canvas: ReturnType<typeof createCanvas>): boolean {
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // Every 4th byte is alpha. If any pixel is opaque OR has any RGB value,
  // we consider the canvas non-empty.
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0 || data[i + 3] !== 0) {
      return true;
    }
  }
  return false;
}

describe('F2a — every pattern renders against a 2-color scheme', () => {
  for (const pattern of patternRegistry) {
    it(`${pattern.name} renders without throwing`, () => {
      const canvas = createCanvas(64, 64);
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      const options = makeOptions(TWO_COLOR_SCHEME);

      expect(() => pattern.generate(ctx, options)).not.toThrow();
      expect(isCanvasNonEmpty(canvas)).toBe(true);
    });
  }
});
