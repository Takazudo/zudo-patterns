import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'density', label: 'Fiber Density', type: 'slider', min: 1, max: 8, step: 0.5, defaultValue: 4 },
  { key: 'fiberLength', label: 'Fiber Length', type: 'slider', min: 2, max: 12, step: 0.5, defaultValue: 5 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Paper Fiber — speckled paper-fiber tooth texture (many tiny strokes).
 *
 * Draws a large number of short, faint, randomly-oriented strokes to mimic the
 * tooth of fibrous paper. Stroke count is bounded to width*height/k for speed.
 */
// scheme-mode: semantic — bg + faint fiber strokes from fg pool
export const paperFiber: PatternGenerator = {
  name: 'paper-fiber',
  displayName: 'Paper Fiber',
  description: 'Speckled paper tooth from many tiny faint randomly-oriented strokes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const fiberLength = getParam(options, paramDefs, 'fiberLength');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Bound strokes to width*height/k. density scales how many.
    const k = Math.max(8, Math.round(40 / density));
    const count = Math.min(
      Math.floor((width * height) / 4),
      Math.floor((width * height) / k),
    );
    const len = fiberLength * granularity;

    ctx.lineWidth = 1;
    ctx.lineCap = 'round';

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const angle = rand() * Math.PI * 2;
      const l = len * (0.4 + rand() * 0.6);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const alpha = 0.04 + rand() * 0.12;
      ctx.strokeStyle = withAlpha(fgColors[(colorIdx + colorOffset) % fgColors.length], alpha);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(angle) * l, y + Math.sin(angle) * l);
      ctx.stroke();
    }
  },
};
