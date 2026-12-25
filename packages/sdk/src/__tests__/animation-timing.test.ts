import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOOP_DURATION_MS,
  frameCountForDuration,
  isLoopBoundary,
  timeSecForFrame,
  timeSecForFrameInLoop,
  timeSecForFrameInLoopByDuration,
} from '../animation-timing.js';
import { evalSource, type LfoSource, type NoiseSource, type ArEnvSource } from '../param-modulation.js';

describe('timeSecForFrame', () => {
  it('returns 0 for frame 0 at any fps', () => {
    expect(timeSecForFrame(0, 1)).toBe(0);
    expect(timeSecForFrame(0, 30)).toBe(0);
    expect(timeSecForFrame(0, 60)).toBe(0);
  });

  it('fps=1: frame 1 → 1s, frame 5 → 5s', () => {
    expect(timeSecForFrame(1, 1)).toBe(1);
    expect(timeSecForFrame(5, 1)).toBe(5);
  });

  it('fps=30: frame 30 → 1s, frame 15 → 0.5s', () => {
    expect(timeSecForFrame(30, 30)).toBe(1);
    expect(timeSecForFrame(15, 30)).toBe(0.5);
  });

  it('fps=60: frame 60 → 1s, frame 120 → 2s', () => {
    expect(timeSecForFrame(60, 60)).toBe(1);
    expect(timeSecForFrame(120, 60)).toBe(2);
  });

  it('throws on fps = 0', () => {
    expect(() => timeSecForFrame(0, 0)).toThrow(RangeError);
  });

  it('throws on negative fps', () => {
    expect(() => timeSecForFrame(5, -1)).toThrow(RangeError);
  });
});

describe('frameCountForDuration', () => {
  it('returns 0 for zero duration', () => {
    expect(frameCountForDuration(0, 30)).toBe(0);
  });

  it('returns 0 for negative duration', () => {
    expect(frameCountForDuration(-100, 30)).toBe(0);
  });

  it('fps=1: 1000ms → 1 frame, 5000ms → 5 frames', () => {
    expect(frameCountForDuration(1000, 1)).toBe(1);
    expect(frameCountForDuration(5000, 1)).toBe(5);
  });

  it('fps=30: 1000ms → 30 frames', () => {
    expect(frameCountForDuration(1000, 30)).toBe(30);
  });

  it('fps=60: 1000ms → 60 frames', () => {
    expect(frameCountForDuration(1000, 60)).toBe(60);
  });

  it('sub-frame duration rounds consistently: 33ms at 30fps ≈ 1 frame', () => {
    // 33ms * 30fps / 1000 = 0.99 → rounds to 1
    expect(frameCountForDuration(33, 30)).toBe(1);
  });

  it('sub-frame duration: 16ms at 60fps ≈ 1 frame', () => {
    // 16ms * 60fps / 1000 = 0.96 → rounds to 1
    expect(frameCountForDuration(16, 60)).toBe(1);
  });

  it('throws on fps = 0', () => {
    expect(() => frameCountForDuration(1000, 0)).toThrow(RangeError);
  });

  it('throws on negative fps', () => {
    expect(() => frameCountForDuration(1000, -30)).toThrow(RangeError);
  });
});

describe('isLoopBoundary', () => {
  it('returns true for frame 0 (start of loop)', () => {
    expect(isLoopBoundary(0, 30)).toBe(true);
    expect(isLoopBoundary(0, 60)).toBe(true);
  });

  it('returns true when frameIndex equals frameCount (exclusive end / seam)', () => {
    expect(isLoopBoundary(30, 30)).toBe(true);
    expect(isLoopBoundary(60, 60)).toBe(true);
  });

  it('returns false for frames in the middle', () => {
    expect(isLoopBoundary(1, 30)).toBe(false);
    expect(isLoopBoundary(15, 30)).toBe(false);
    expect(isLoopBoundary(29, 30)).toBe(false);
  });

  it('returns false when frameIndex is past frameCount', () => {
    expect(isLoopBoundary(31, 30)).toBe(false);
  });
});

describe('timeSecForFrameInLoop', () => {
  it('returns 0 for frame 0 regardless of params', () => {
    expect(timeSecForFrameInLoop(0, 30, 4)).toBe(0);
    expect(timeSecForFrameInLoop(0, 120, 4)).toBe(0);
    expect(timeSecForFrameInLoop(0, 11, 2.7)).toBe(0);
  });

  it('returns durationSec for frameIndex === frameCount (seam wrap target maps to T)', () => {
    expect(timeSecForFrameInLoop(30, 30, 4)).toBeCloseTo(4, 10);
    expect(timeSecForFrameInLoop(120, 120, 4)).toBeCloseTo(4, 10);
  });

  it('throws if frameCount is 0', () => {
    expect(() => timeSecForFrameInLoop(0, 0, 4)).toThrow(RangeError);
  });

  it('throws if frameCount is negative', () => {
    expect(() => timeSecForFrameInLoop(0, -1, 4)).toThrow(RangeError);
  });

  it('integer D: equals timeSecForFrame (default 4s/30fps, 4s/60fps, 4s/24fps)', () => {
    // For integer D, frameCount = D exactly, so (i/frameCount)*durationSec = i/fps.
    const cases: Array<[number, number]> = [
      [4000, 30],  // D = 120 — default
      [4000, 60],  // D = 240
      [4000, 24],  // D = 96
      [4000, 12],  // D = 48
    ];
    for (const [durationMs, fps] of cases) {
      const durationSec = durationMs / 1000;
      const frameCount = frameCountForDuration(durationMs, fps);
      for (let i = 0; i < frameCount; i++) {
        expect(timeSecForFrameInLoop(i, frameCount, durationSec)).toBeCloseTo(
          timeSecForFrame(i, fps),
          8,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// AXIS 2 (fixed) + AXIS 4 acceptance tests (mirroring the sandbox harness)
// ---------------------------------------------------------------------------

/**
 * For a loop of `frameCount` frames at `durationSec`, compute the tau-step
 * for a mid-loop frame transition (frame i -> frame i+1) and the seam
 * transition (frame N-1 -> wrapped frame 0). Returns both as tau values.
 */
function seamVsMidTauStep(frameCount: number, durationSec: number): { seamStep: number; midStep: number } {
  const midIdx = Math.max(1, Math.floor(frameCount / 2));
  const tMid = timeSecForFrameInLoop(midIdx, frameCount, durationSec);
  const tMidNext = timeSecForFrameInLoop(midIdx + 1, frameCount, durationSec);
  const midStep = (tMidNext - tMid) / durationSec;

  const tLast = timeSecForFrameInLoop(frameCount - 1, frameCount, durationSec);
  const tWrap = timeSecForFrameInLoop(frameCount, frameCount, durationSec); // = durationSec
  const seamStep = (tWrap - tLast) / durationSec;

  return { seamStep, midStep };
}

describe('loop-continuity fix: seam tau-step equals mid-loop step (AXIS 2 fixed)', () => {
  /**
   * Matrix from findings.md — covers integer D (clean baseline) and
   * non-integer D (the defect cases). All must be even after the fix.
   */
  const cases: Array<{ label: string; durationMs: number; fps: number }> = [
    // Integer D (defaults — must stay clean)
    { label: 'default 4s/30fps (D=120)', durationMs: 4000, fps: 30 },
    { label: 'default 4s/60fps (D=240)', durationMs: 4000, fps: 60 },
    { label: '4s/24fps (D=96)', durationMs: 4000, fps: 24 },
    { label: '4s/12fps (D=48)', durationMs: 4000, fps: 12 },
    // Non-integer D (the defect cases from findings.md)
    { label: '3.333s/30fps (D=99.99) DWELL', durationMs: 3333, fps: 30 },
    { label: '2.7s/11fps (D=29.7) DWELL 0.70x', durationMs: 2700, fps: 11 },
    { label: '4.05s/30fps (D=121.5) DWELL 0.50x', durationMs: 4050, fps: 30 },
    { label: '1.5s/7fps (D=10.5) DWELL 0.50x', durationMs: 1500, fps: 7 },
    { label: '3.7s/9fps (D=33.3) JUMP 1.30x', durationMs: 3700, fps: 9 },
  ];

  for (const { label, durationMs, fps } of cases) {
    it(`${label}: seam/reg ≈ 1.0`, () => {
      const durationSec = durationMs / 1000;
      const frameCount = frameCountForDuration(durationMs, fps);
      if (frameCount < 2) return; // can't compute a mid-step for 1-frame loops
      const { seamStep, midStep } = seamVsMidTauStep(frameCount, durationSec);
      expect(seamStep).toBeCloseTo(midStep, 10);
    });
  }
});

describe('seamless-loop invariant still holds after fix: source(0) === source(T) (AXIS 4)', () => {
  const T = 4; // durationSec

  function lfo(waveform: LfoSource['waveform'], rate: number): LfoSource {
    return { kind: 'lfo', waveform, rate, phase: 0 };
  }
  function noise(): NoiseSource {
    return { kind: 'noise', radius: 2, scale: 1, seed: 7 };
  }
  function arEnv(): ArEnvSource {
    return { kind: 'arEnv', attack: 0.3, release: 0.5, attackCurve: 'linear', releaseCurve: 'linear', curveAmount: 2 };
  }

  const sources: Array<{ name: string; src: LfoSource | NoiseSource | ArEnvSource }> = [
    { name: 'lfo/sine', src: lfo('sine', 2) },
    { name: 'lfo/triangle', src: lfo('triangle', 2) },
    { name: 'lfo/sawtooth', src: lfo('sawtooth', 3) },
    { name: 'lfo/square', src: lfo('square', 4) },
    { name: 'noise', src: noise() },
    { name: 'arEnv', src: arEnv() },
  ];

  for (const { name, src } of sources) {
    it(`${name}: evalSource(0, T) === evalSource(T, T)`, () => {
      // frame 0 -> timeSec = 0; frame N -> timeSec = T (wraps to tau=0 via loopPhase)
      const val0 = evalSource(src, 0, T);
      const valT = evalSource(src, T, T);
      expect(val0).toBe(valT);
    });
  }

  it('loop-fraction timeSec at frame N equals durationSec (confirming tau wraps to 0)', () => {
    // timeSecForFrameInLoop(frameCount, frameCount, durationSec) = durationSec
    // so loopPhase(durationSec, durationSec) = frac(1) = 0 = loopPhase(0, durationSec)
    const frameCount = 30;
    expect(timeSecForFrameInLoop(frameCount, frameCount, T)).toBeCloseTo(T, 10);
  });
});

describe('DEFAULT_LOOP_DURATION_MS', () => {
  it('equals 4000', () => {
    expect(DEFAULT_LOOP_DURATION_MS).toBe(4000);
  });
});

describe('timeSecForFrameInLoopByDuration', () => {
  it('frameIndex = 0 always maps to 0', () => {
    expect(timeSecForFrameInLoopByDuration(0, 30, 4000)).toBe(0);
    expect(timeSecForFrameInLoopByDuration(0, 60, 4000)).toBe(0);
    expect(timeSecForFrameInLoopByDuration(0, 11, 2700)).toBe(0);
    expect(timeSecForFrameInLoopByDuration(0, 9, 3700)).toBe(0);
  });

  it('output equals the manual timeSecForFrameInLoop chain — integer D cases', () => {
    // Integer D means fps * (durationMs/1000) is an integer — no rounding artefact
    const cases: Array<{ fps: number; durationMs: number }> = [
      { fps: 30, durationMs: 4000 }, // D = 120
      { fps: 60, durationMs: 4000 }, // D = 240
      { fps: 24, durationMs: 4000 }, // D = 96
      { fps: 12, durationMs: 4000 }, // D = 48
    ];
    for (const { fps, durationMs } of cases) {
      const frameCount = frameCountForDuration(durationMs, fps);
      const durationSec = durationMs / 1000;
      for (let i = 0; i <= frameCount; i++) {
        const expected = timeSecForFrameInLoop(i, Math.max(1, frameCount), durationSec);
        expect(timeSecForFrameInLoopByDuration(i, fps, durationMs)).toBeCloseTo(expected, 10);
      }
    }
  });

  it('output equals the manual timeSecForFrameInLoop chain — non-integer D cases', () => {
    // Non-integer D: fps * (durationMs/1000) is not an integer — round() is applied
    const cases: Array<{ fps: number; durationMs: number }> = [
      { fps: 30, durationMs: 3333 }, // D ≈ 99.99
      { fps: 11, durationMs: 2700 }, // D = 29.7
      { fps: 30, durationMs: 4050 }, // D = 121.5
      { fps: 7, durationMs: 1500 },  // D = 10.5
      { fps: 9, durationMs: 3700 },  // D ≈ 33.3
    ];
    for (const { fps, durationMs } of cases) {
      const frameCount = frameCountForDuration(durationMs, fps);
      const durationSec = durationMs / 1000;
      for (let i = 0; i <= frameCount; i++) {
        const expected = timeSecForFrameInLoop(i, Math.max(1, frameCount), durationSec);
        expect(timeSecForFrameInLoopByDuration(i, fps, durationMs)).toBeCloseTo(expected, 10);
      }
    }
  });

  it('even seam step: per-frame tau step at seam equals mid-loop step within float epsilon', () => {
    const cases: Array<{ fps: number; durationMs: number }> = [
      // Integer D
      { fps: 30, durationMs: 4000 },
      { fps: 60, durationMs: 4000 },
      // Non-integer D
      { fps: 30, durationMs: 3333 },
      { fps: 11, durationMs: 2700 },
      { fps: 9, durationMs: 3700 },
    ];
    for (const { fps, durationMs } of cases) {
      const frameCount = frameCountForDuration(durationMs, fps);
      if (frameCount < 2) continue; // can't compute a mid-step for 1-frame loops
      const durationSec = durationMs / 1000;

      const midIdx = Math.max(1, Math.floor(frameCount / 2));
      const midStep =
        (timeSecForFrameInLoopByDuration(midIdx + 1, fps, durationMs) -
          timeSecForFrameInLoopByDuration(midIdx, fps, durationMs)) /
        durationSec;

      const seamStep =
        (timeSecForFrameInLoopByDuration(frameCount, fps, durationMs) -
          timeSecForFrameInLoopByDuration(frameCount - 1, fps, durationMs)) /
        durationSec;

      expect(seamStep).toBeCloseTo(midStep, 10);
    }
  });

  it('throws on non-positive fps (delegates to frameCountForDuration)', () => {
    expect(() => timeSecForFrameInLoopByDuration(0, 0, 4000)).toThrow(RangeError);
    expect(() => timeSecForFrameInLoopByDuration(0, -1, 4000)).toThrow(RangeError);
  });
});
