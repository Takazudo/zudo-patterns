import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Number of nested square frames (before granularity fold).
  { type: 'slider', key: 'frameCount', label: 'Frame Count', min: 6, max: 40, step: 1, defaultValue: 20 },
  // Cumulative rotation added per frame (radians) — the spiral-twist illusion source.
  { type: 'slider', key: 'rotStep', label: 'Rotation Step', min: 0, max: 0.3, step: 0.01, defaultValue: 0.08 },
  // Stroke weight of each frame as a fraction of the spacing between frames.
  { type: 'slider', key: 'frameWeight', label: 'Frame Weight', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.4 },
];

/**
 * Nested rotating frames — concentric square outlines, each rotated a little
 * more than the last. The cumulative twist makes the static nested squares
 * read as a continuous spiraling tunnel.
 */
// scheme-mode: minimal-2
export const nestedRotatingFrames: PatternGenerator = {
  name: 'nested-rotating-frames',
  displayName: 'Nested Rotating Frames',
  description: 'Concentric square frames each rotated more than the last into a twist tunnel',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const frameCount = Math.max(3, Math.round(getParam(options, paramDefs, 'frameCount') * granularity));
    const rotStep = getParam(options, paramDefs, 'rotStep');
    const frameWeight = getParam(options, paramDefs, 'frameWeight');

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    const cx = width / 2;
    const cy = height / 2;
    const maxHalf = Math.hypot(width, height) / 2;
    const step = maxHalf / frameCount;
    ctx.lineWidth = Math.max(1, step * frameWeight);

    // Draw outermost-first so inner frames sit on top.
    for (let i = frameCount; i >= 1; i--) {
      const half = i * step;
      const rot = i * rotStep;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.strokeStyle = (i & 1) === 0 ? colA : colB;
      ctx.strokeRect(-half, -half, half * 2, half * 2);
      ctx.restore();
    }
  },
};
