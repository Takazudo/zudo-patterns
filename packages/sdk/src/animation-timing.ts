/**
 * Frame ↔ time conversion helpers shared across Composer preview,
 * CLI export, frame-capture render, and movie export so all paths
 * agree on the same arithmetic.
 */

/**
 * Returns the time in seconds for the given frame index at the given fps.
 * Throws if fps is non-positive.
 */
export function timeSecForFrame(frameIndex: number, fps: number): number {
  if (fps <= 0) {
    throw new RangeError(`fps must be positive, got ${fps}`);
  }
  return frameIndex / fps;
}

/**
 * Returns the integer number of frames needed to cover a duration (in
 * milliseconds) at the given fps. Uses round() so sub-frame durations
 * are handled consistently. Returns 0 for non-positive durations.
 * Throws if fps is non-positive.
 */
export function frameCountForDuration(durationMs: number, fps: number): number {
  if (fps <= 0) {
    throw new RangeError(`fps must be positive, got ${fps}`);
  }
  if (durationMs <= 0) {
    return 0;
  }
  return Math.round((durationMs / 1000) * fps);
}

/**
 * Returns the time in seconds for the given frame index mapped by loop
 * fraction: `(frameIndex / frameCount) * durationSec`. This evens every
 * per-frame phase step (including the seam from frame N-1 back to frame 0)
 * for all (duration, fps) combinations, including non-integer
 * `D = fps * durationSec`.
 *
 * Use this instead of `timeSecForFrame` wherever the timeSec feeds the
 * modulation engine (`resolveModulatedParams` / `evalSource`) so the seam
 * tau-step equals a regular mid-loop per-frame tau-step within float epsilon.
 *
 * Preserves the seamless-loop invariant by construction: frame 0 maps to
 * tau = 0, and frame N (= frameCount, the wrap target) also maps to tau = 0
 * via `loopPhase`'s frac(), so `source(0) === source(T)` is untouched.
 *
 * Throws if frameCount is not positive.
 */
export function timeSecForFrameInLoop(
  frameIndex: number,
  frameCount: number,
  durationSec: number,
): number {
  if (frameCount <= 0) {
    throw new RangeError(`frameCount must be positive, got ${frameCount}`);
  }
  return (frameIndex / frameCount) * durationSec;
}

/**
 * Returns true if frameIndex is at a loop boundary — either the very
 * first frame (0) or the exclusive-end frame equal to frameCount.
 * Useful for "is this the seam frame" decisions when building seamless
 * animation loops.
 */
export function isLoopBoundary(frameIndex: number, frameCount: number): boolean {
  return frameIndex === 0 || frameIndex === frameCount;
}

/**
 * Default loop duration used across the modulation engine and animation
 * export paths unless the caller specifies a different duration.
 */
export const DEFAULT_LOOP_DURATION_MS = 4000;

/**
 * Duration-keyed convenience wrapper around `timeSecForFrameInLoop`.
 * Derives `frameCount = frameCountForDuration(durationMs, fps)` and returns
 * `timeSecForFrameInLoop(frameIndex, Math.max(1, frameCount), durationMs / 1000)`.
 *
 * Preserves the seamless-loop invariant by construction: all arithmetic
 * delegates to `timeSecForFrameInLoop`, so frame 0 maps to tau = 0 and the
 * seam tau-step equals a regular mid-loop per-frame tau-step within float
 * epsilon. `fps` / `durationMs` validation (non-positive fps) delegates to
 * `frameCountForDuration`'s existing RangeError.
 */
export function timeSecForFrameInLoopByDuration(
  frameIndex: number,
  fps: number,
  durationMs: number,
): number {
  const frameCount = frameCountForDuration(durationMs, fps);
  return timeSecForFrameInLoop(frameIndex, Math.max(1, frameCount), durationMs / 1000);
}
