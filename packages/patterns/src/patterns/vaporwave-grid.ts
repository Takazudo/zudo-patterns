import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'lineCount',
    label: 'Line Count',
    type: 'slider',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales grid line spacing.
  granularityParam(),
  {
    key: 'horizon',
    label: 'Horizon',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.4,
    advanced: true,
  },
  {
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
    advanced: true,
  },
];

/**
 * vaporwave-grid — a neon perspective grid receding to a horizon line. Vertical
 * lines converge to a vanishing point and horizontal lines compress as they
 * approach the horizon, evoking 80s vaporwave aesthetics.
 */
// scheme-mode: semantic — bg + neon grid lines from fg pool
export const vaporwaveGrid: PatternGenerator = {
  name: 'vaporwave-grid',
  displayName: 'Vaporwave Grid',
  description: 'Neon perspective grid receding to a horizon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineCount = Math.max(2, Math.round(getParam(options, paramDefs, 'lineCount') / granularity));
    const horizonFrac = getParam(options, paramDefs, 'horizon');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');

    // Pick two foreground colors for the grid (consume rand unconditionally).
    const gridColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const horizonColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const horizonY = height * horizonFrac;
    const vanishX = width / 2;

    ctx.lineWidth = lineWeight;
    ctx.lineCap = 'round';

    // Horizon glow line
    ctx.strokeStyle = horizonColor;
    ctx.lineWidth = lineWeight * 2;
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(width, horizonY);
    ctx.stroke();

    ctx.strokeStyle = gridColor;
    ctx.lineWidth = lineWeight;

    // Vertical converging lines: evenly spaced at the bottom, converge to vanish point.
    for (let i = -lineCount; i <= lineCount; i++) {
      const bottomX = vanishX + (i / lineCount) * width;
      ctx.beginPath();
      ctx.moveTo(bottomX, height);
      ctx.lineTo(vanishX, horizonY);
      ctx.stroke();
    }

    // Horizontal lines compressed toward horizon (perspective).
    for (let i = 1; i <= lineCount + 4; i++) {
      const t = i / (lineCount + 4);
      // Non-linear: compress near horizon.
      const y = horizonY + (height - horizonY) * (t * t);
      if (y > height + 2) continue;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
