import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Fraction each frame shrinks relative to its parent (tunnel depth feel).
  { type: 'slider', key: 'shrink', label: 'Shrink Ratio', min: 0.78, max: 0.96, step: 0.01, defaultValue: 0.86 },
  // Off-center bias of the vanishing point, randomized per seed.
  { type: 'slider', key: 'skew', label: 'Vanishing Skew', min: 0, max: 0.4, step: 0.02, defaultValue: 0.15 },
];

/**
 * Nested frames — deeply nested rectangular frames receding toward an
 * off-center vanishing point, producing a tunnel illusion. Drawn back-to-front
 * (largest first) so the inner frames overlay correctly.
 */
// scheme-mode: semantic — bg + frame colors cycle from fg pool
export const nestedFrames: PatternGenerator = {
  name: 'nested-frames',
  displayName: 'Nested Frames',
  description: 'Deeply nested rectangular frames receding to a tunnel illusion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const shrink = getParam(options, paramDefs, 'shrink');
    const skew = getParam(options, paramDefs, 'skew');

    // The outermost frame is larger than the canvas so it always fills it.
    // Granularity scales the starting frame size (higher = bigger / fewer frames).
    let w = Math.max(width, height) * 1.4 * granularity;
    let h = w * (height / width);

    // Off-center vanishing point.
    const sgnX = rand() < 0.5 ? -1 : 1;
    const sgnY = rand() < 0.5 ? -1 : 1;
    const vpx = width / 2 + sgnX * skew * width;
    const vpy = height / 2 + sgnY * skew * height;

    const colorBase = Math.floor(rand() * fgColors.length);

    ctx.lineJoin = 'miter';

    // Build frame sizes outer→inner, then draw back-to-front.
    const frames: number[] = [];
    let cw = w;
    let ch = h;
    let guard = 0;
    while (cw > Math.max(width, height) / 80 && guard < 400) {
      frames.push(cw);
      cw *= shrink;
      ch *= shrink;
      guard++;
    }

    // Ensure non-empty even at tiny canvas: at least a few frames.
    if (frames.length === 0) frames.push(w);

    for (let i = 0; i < frames.length; i++) {
      const fw = frames[i];
      const fh = fw * (height / width);
      const x = vpx - fw / 2;
      const y = vpy - fh / 2;
      ctx.fillStyle = fgColors[wrapIndex(colorBase + i, fgColors.length)];
      ctx.fillRect(x, y, fw, fh);
      w = fw;
      h = fh;
    }
  },
};
