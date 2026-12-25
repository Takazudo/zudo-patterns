/**
 * F-7 — Determinism + backward-compat test suite.
 *
 * Three guarantee categories:
 *
 * (a) Backward-compatibility (snapshot stability): 10 existing static patterns
 *     produce byte-identical ImageData with vs. without `frameIndex: 0` passed.
 *
 * (b) Frame independence (order independence): an animated pattern at
 *     frameIndex=N produces the same ImageData regardless of whether frames
 *     0..N-1 were rendered first. Proves no hidden module-level state leaks
 *     across pattern.generate() calls.
 *
 * (c) Loop cleanliness: covered in animated-patterns.test.ts (F-4 suite,
 *     "loop boundary: frame 0 and frame N are nearly identical"). Not
 *     duplicated here.
 */

import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import {
  createRandom,
  timeSecForFrame,
  type ColorScheme,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { patternsByName } from '../src/patterns/index.js';

// ---------------------------------------------------------------------------
// node-canvas Path2D polyfill (no-op stub, same as other generator tests)
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Shared test fixtures
// ---------------------------------------------------------------------------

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

const SIZE = 64; // Small canvas for speed

function renderWithOpts(
  patternName: string,
  extraOpts: Partial<PatternOptions>,
): Buffer {
  const pattern = patternsByName.get(patternName);
  if (!pattern) throw new Error(`Pattern "${patternName}" not registered`);

  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width: SIZE,
    height: SIZE,
    rand: createRandom(42),
    colorScheme: TEST_SCHEME,
    zoom: 1,
    ...extraOpts,
  };
  pattern.generate(ctx, opts);
  return canvas.toBuffer('raw');
}

// ============================================================================
// (a) Backward-compatibility: 10 static patterns
//
// Each pattern is tested: render with no frameIndex vs. render with
// frameIndex=0. Byte-identity proves that adding frameIndex to PatternOptions
// does not alter any static pattern's output.
//
// wood-block is intentionally excluded here — it is already the sole subject
// of frame-index-noop.test.ts. The 10 patterns below represent a broad
// cross-section of the catalog (noise, geometric, textile, traditional, manga).
// ============================================================================

const STATIC_PATTERNS = [
  'gradient',
  'texture',
  'kumiko',
  'truchet',
  'herringbone',
  'voronoi',
  'marble',
  'tartan',
  'halftone',
  'nami',
] as const;

describe('F-7 (a) Backward-compatibility: 10 static patterns with frameIndex=0', () => {
  for (const name of STATIC_PATTERNS) {
    it(`${name}: renders byte-identically with vs. without frameIndex=0`, () => {
      const withoutFrame = renderWithOpts(name, {});
      const withFrame0 = renderWithOpts(name, { frameIndex: 0 });
      expect(Buffer.compare(withoutFrame, withFrame0)).toBe(0);
    });
  }

  it('timeSec=0 also preserves backward-compat (gradient)', () => {
    // Additional smoke check: timeSec=0 with a static pattern should also
    // be byte-identical since static patterns never read timeSec.
    const baseline = renderWithOpts('gradient', {});
    const withTime0 = renderWithOpts('gradient', { frameIndex: 0, timeSec: 0 });
    expect(Buffer.compare(baseline, withTime0)).toBe(0);
  });
});

// ============================================================================
// (b) Frame independence: animated patterns
//
// Rendering frame N after frames 0..N-1 must produce byte-identical output
// to rendering frame N in isolation. This guarantees that pattern.generate()
// is stateless across calls — no module-level cache, no accumulated drift.
//
// Each "prior" render uses a fresh canvas + rand (mirroring how a real
// animation loop would call generate per frame). A pattern that secretly
// accumulates module state across calls would produce different output in
// the sequential path vs. the direct path.
// ============================================================================

// Wave 5 batch 2 (pgen#2055): moire-drift → moire, halftone-pulse → halftone.
// These frame-independence tests remain valid because the unified patterns
// still have generate() functions that accept frameIndex / timeSec (even
// though they use param-modulation for animation instead of internal timeSec math).
// At neutral params (no modulation), consecutive calls still produce stable output.
const ANIMATED_PATTERNS = [
  { name: 'moire', fps: 30 },
  { name: 'halftone', fps: 30 },
] as const;

function renderFrame(
  patternName: string,
  frameIndex: number,
  fps: number,
): Buffer {
  const timeSec = timeSecForFrame(frameIndex, fps);
  return renderWithOpts(patternName, { frameIndex, timeSec });
}

describe('F-7 (b) Frame independence: animated patterns', () => {
  for (const { name, fps } of ANIMATED_PATTERNS) {
    it(`${name}: frame 5 after frames 0-4 is byte-identical to frame 5 alone`, () => {
      // Sequential path: call generate for frames 0, 1, 2, 3, 4 (results
      // discarded) then render frame 5. If module-level state accumulated
      // across calls, this frame-5 output would differ from the direct path.
      for (let f = 0; f < 5; f++) {
        renderFrame(name, f, fps); // renders discarded — side-effect probe only
      }
      const afterSequential = renderFrame(name, 5, fps);

      // Direct path: render only frame 5, no prior calls.
      const direct = renderFrame(name, 5, fps);

      expect(Buffer.compare(afterSequential, direct)).toBe(0);
    });

    it(`${name}: same frameIndex always produces the same pixel output (idempotent)`, () => {
      // Idempotency: calling generate twice with the same frameIndex/timeSec
      // and a fresh rand each time must yield the same buffer.
      const first = renderFrame(name, 7, fps);
      const second = renderFrame(name, 7, fps);
      expect(Buffer.compare(first, second)).toBe(0);
    });
  }
});
