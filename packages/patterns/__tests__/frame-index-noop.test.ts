/**
 * F-1 — frameIndex backward-compat contract.
 *
 * Existing patterns are static: they must not branch on `frameIndex` because
 * they never read it. This test renders wood-block twice — once without
 * `frameIndex` and once with `frameIndex: 0` — and asserts the pixel output
 * is byte-identical, proving that adding `frameIndex` to `PatternOptions`
 * does not silently alter any existing pattern's output.
 */

import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { patternsByName } from '../src/patterns/index.js';

// Polyfill Path2D for node-canvas environments (no-op stub).
class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const TEST_SCHEME: ColorScheme = {
  id: 'builtin:test-8',
  name: 'Test 8',
  palette: [
    '#101820',
    '#f4d35e',
    '#ee964b',
    '#f95738',
    '#0d3b66',
    '#5fa8d3',
    '#62b6cb',
    '#cae9ff',
  ],
};

function hashRender(extraOpts: Partial<PatternOptions> = {}): string {
  const pattern = patternsByName.get('wood-block');
  if (!pattern) throw new Error('wood-block pattern not registered');

  const canvas = createCanvas(96, 96);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width: 96,
    height: 96,
    rand: createRandom(42),
    colorScheme: TEST_SCHEME,
    zoom: 1,
    ...extraOpts,
  };
  pattern.generate(ctx, opts);
  const buf = canvas.toBuffer('raw');
  return createHash('sha256').update(buf).digest('hex');
}

describe('F-1 — frameIndex noop for static patterns', () => {
  it('wood-block renders identically with no frameIndex vs frameIndex 0', () => {
    const hashNoFrame = hashRender();
    const hashFrame0 = hashRender({ frameIndex: 0 });
    expect(hashFrame0).toBe(hashNoFrame);
  });

  it('wood-block renders identically with no timeSec vs timeSec 0', () => {
    const hashNoTime = hashRender();
    const hashTime0 = hashRender({ timeSec: 0 });
    expect(hashTime0).toBe(hashNoTime);
  });

  it('wood-block renders identically with both frameIndex and timeSec at 0', () => {
    const hashNoFrame = hashRender();
    const hashBoth = hashRender({ frameIndex: 0, timeSec: 0 });
    expect(hashBoth).toBe(hashNoFrame);
  });
});
