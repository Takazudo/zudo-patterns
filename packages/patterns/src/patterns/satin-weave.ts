import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'shafts',
    label: 'Shafts',
    min: 4,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
];

/**
 * Satin Float Weave — 5-shaft satin with non-adjacent tie-down points.
 * Long warp floats scattered so no diagonal forms, giving the lustrous look.
 */
// scheme-mode: minimal-2
export const satinWeave: PatternGenerator = {
  name: 'satin-weave',
  displayName: 'Satin Float Weave',
  description: 'A lustrous satin binding where long warp floats skip several wefts before tying down, the scattered interlacings spaced so no diagonal line ever forms.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const shafts = Math.round(getParam(options, paramDefs, 'shafts'));

    const threadSize = Math.max(2, Math.round((Math.min(width, height) / 28) / granularity));

    const fg = fgColors[0];

    // Satin move number: for 5-shaft satin move=2 gives non-adjacent tie-downs.
    // Move must be coprime with shafts.
    const move = shafts <= 4 ? 2 : shafts <= 6 ? 2 : 3;

    const cols = Math.ceil(width / threadSize) + 4;
    const rows = Math.ceil(height / threadSize) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, threadSize);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * threadSize + ox;
        const y = row * threadSize + oy;

        if (x > width + threadSize || y > height + threadSize) continue;

        const c = ((col % shafts) + shafts) % shafts;
        const r = ((row % shafts) + shafts) % shafts;
        // Tie-down at specific interlacing point for each warp thread
        const tieDown = (c * move) % shafts;
        const isWarp = r !== tieDown;

        ctx.fillStyle = isWarp ? fg : bg;
        ctx.fillRect(x, y, threadSize, threadSize);
      }
    }

    // Subtle thread boundary lines
    ctx.strokeStyle = bg;
    ctx.lineWidth = 0.5;
    ctx.globalAlpha = 0.2;
    for (let row = -2; row < rows; row++) {
      const y = row * threadSize + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    for (let col = -2; col < cols; col++) {
      const x = col * threadSize + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  },
};
