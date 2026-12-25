/**
 * Cross-path timeSec parity regression gate (pgen#2158 / pgen#2149).
 *
 * Every modulation/animation-feeding render path was unified in Waves 1–2
 * of the modulation-timing-unify epic (pgen#2152–pgen#2155). They now fall into two
 * equivalent forms:
 *
 *   (A) timeSecForFrameInLoopByDuration(frameIndex, fps, durationMs)
 *   (B) timeSecForFrameInLoop(frameIndex, Math.max(1, frameCountForDuration(durationMs, fps)), durationMs / 1000)
 *
 * Form (A) is used by: resolve-bg-anim-params.ts, composer-gpu-bg.ts,
 *   gpu-layer-render.ts.
 * Form (B) is used by: use-gpu-canvas.ts, generate-on-canvas.ts,
 *   use-animation-playback.ts, src/renderer.ts.
 *
 * This test asserts that (A) and (B) produce bit-identical results for a
 * representative matrix of (frameIndex, fps, durationMs) including both
 * integer-D (D = fps * durationSec) and non-integer-D cases, and that the
 * seam frame (frameIndex === frameCount) is covered.
 *
 * Uses toBe (exact equality) — both sides execute the *same* arithmetic by
 * construction, so any difference is a float identity break, which toBe catches.
 *
 * Note: animation-timing.test.ts already exercises these functions in depth
 * (AXIS 2/4, seamless-loop invariants). This file is the named regression gate
 * for pgen#2149 — a stable, labelled cross-path contract rather than a unit test
 * of the helper itself.
 */

import { describe, expect, it } from 'vitest';
import {
  frameCountForDuration,
  timeSecForFrameInLoop,
  timeSecForFrameInLoopByDuration,
} from '../animation-timing.js';

// ---------------------------------------------------------------------------
// Matrix of (fps, durationMs) cases covering integer-D and non-integer-D
// ---------------------------------------------------------------------------

const CASES: Array<{ label: string; fps: number; durationMs: number }> = [
  // Integer D = fps * (durationMs/1000)
  { label: '30fps / 4000ms  D=120', fps: 30, durationMs: 4000 },
  { label: '60fps / 4000ms  D=240', fps: 60, durationMs: 4000 },
  { label: '24fps / 4000ms  D=96', fps: 24, durationMs: 4000 },
  { label: '12fps / 5000ms  D=60', fps: 12, durationMs: 5000 },
  // Non-integer D
  { label: '30fps / 3333ms  D≈99.99', fps: 30, durationMs: 3333 },
  { label: '11fps / 2700ms  D=29.7', fps: 11, durationMs: 2700 },
  { label: '30fps / 4050ms  D=121.5', fps: 30, durationMs: 4050 },
  { label: '7fps  / 1500ms  D=10.5', fps: 7, durationMs: 1500 },
  { label: '9fps  / 3700ms  D≈33.3', fps: 9, durationMs: 3700 },
  { label: '60fps / 1234ms  D≈74.04', fps: 60, durationMs: 1234 },
];

describe('cross-path timeSec parity: wrapper-using sites agree with 3-arg-chain sites (#2158)', () => {
  for (const { label, fps, durationMs } of CASES) {
    it(`${label}: timeSecForFrameInLoopByDuration equals manual chain for all frames incl seam`, () => {
      const frameCount = frameCountForDuration(durationMs, fps);
      const effectiveFrameCount = Math.max(1, frameCount);
      const durationSec = durationMs / 1000;

      // Iterate 0 .. frameCount inclusive (seam frame = frameCount).
      for (let i = 0; i <= frameCount; i++) {
        // Form (A): the wrapper used by resolve-bg-anim-params / composer-gpu-bg / gpu-layer-render
        const fromWrapper = timeSecForFrameInLoopByDuration(i, fps, durationMs);

        // Form (B): the manual 3-arg chain used by use-gpu-canvas / generate-on-canvas /
        //           use-animation-playback / src/renderer.ts
        const fromChain = timeSecForFrameInLoop(i, effectiveFrameCount, durationSec);

        // Exact equality — both sides are the same arithmetic by construction.
        expect(fromWrapper).toBe(fromChain);
      }
    });
  }

  it('frame 0 always maps to 0 across all cases', () => {
    for (const { fps, durationMs } of CASES) {
      expect(timeSecForFrameInLoopByDuration(0, fps, durationMs)).toBe(0);
    }
  });

  it('seam frame (frameIndex === frameCount) maps to durationSec across all cases', () => {
    for (const { fps, durationMs } of CASES) {
      const frameCount = frameCountForDuration(durationMs, fps);
      const durationSec = durationMs / 1000;
      const seamTimeSec = timeSecForFrameInLoopByDuration(frameCount, fps, durationMs);
      // Frame N maps to durationSec so that loopPhase(T, T) = frac(1) = 0 (seamless invariant).
      expect(seamTimeSec).toBe(durationSec);
    }
  });
});
