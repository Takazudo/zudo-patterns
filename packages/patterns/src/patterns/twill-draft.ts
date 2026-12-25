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
    key: 'twillStep',
    label: 'Twill Step',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
];

/**
 * Twill Diagonal Draft — 2/2 twill weave grid with offset per row.
 * Warp cells step one thread per pick, producing the classic diagonal rib slope.
 */
// scheme-mode: minimal-2
export const twillDraft: PatternGenerator = {
  name: 'twill-draft',
  displayName: 'Twill Diagonal Draft',
  description: 'The diagonal wale of a 2-over-2 twill weave drawn from its loom draft, warp and weft floats stepping one thread per pick into a steady ribbed slope.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const twillStep = Math.round(getParam(options, paramDefs, 'twillStep'));

    // Thread size: smaller granularity = smaller threads (more threads visible)
    const threadSize = Math.max(2, Math.round((Math.min(width, height) / 32) / granularity));
    const repeatSize = twillStep * 2; // 2-over-2 repeat

    const fg = fgColors[0];

    const cols = Math.ceil(width / threadSize) + 4;
    const rows = Math.ceil(height / threadSize) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, threadSize);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * threadSize + ox;
        const y = row * threadSize + oy;

        if (x > width + threadSize || y > height + threadSize) continue;

        // Twill: warp floats when (col - row) mod repeat < twillStep
        const offset = ((col - row) % repeatSize + repeatSize) % repeatSize;
        const isWarp = offset < twillStep;

        ctx.fillStyle = isWarp ? fg : bg;
        ctx.fillRect(x, y, threadSize, threadSize);
      }
    }

    // Draw thin grid lines to suggest thread structure
    ctx.strokeStyle = bg;
    ctx.lineWidth = 0.5;
    ctx.globalAlpha = 0.3;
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
