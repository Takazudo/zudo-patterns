import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cordThickness',
    label: 'Cord Thickness',
    min: 6,
    max: 40,
    step: 2,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'twistPeriod',
    label: 'Twist Period',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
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
];

// scheme-mode: minimal-2
export const fraserCords: PatternGenerator = {
  name: 'fraser-cords',
  displayName: 'Fraser Twisted Cords',
  description: 'Rope-like twisted-cord strands laid in straight rows that the eye insists are tilted, the diagonal twist texture bending whole parallel lines out of true.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cordThickness = Math.max(6, getParam(options, paramDefs, 'cordThickness') / granularity);
    const twistPeriod = Math.max(4, getParam(options, paramDefs, 'twistPeriod') / granularity);

    const fg = fgColors[0];

    const numRows = Math.ceil(height / cordThickness) + 4;

    for (let row = -2; row < numRows; row++) {
      const ry = row * cordThickness;
      if (ry < -cordThickness || ry > height + cordThickness) continue;

      // Draw the cord row as alternating diagonal light/dark segments
      const numSegs = Math.ceil(width / twistPeriod) + 4;
      for (let s = -2; s < numSegs; s++) {
        const sx = s * twistPeriod;
        if (sx < -twistPeriod || sx > width + twistPeriod) continue;

        // Alternating segments create the twisted-cord appearance
        const isLight = (s + row) % 2 === 0;
        ctx.fillStyle = isLight ? fg : bg;

        // Draw a parallelogram (the diagonal twist element)
        const slant = cordThickness * 0.4;
        ctx.beginPath();
        ctx.moveTo(sx, ry);
        ctx.lineTo(sx + twistPeriod, ry);
        ctx.lineTo(sx + twistPeriod + slant, ry + cordThickness);
        ctx.lineTo(sx + slant, ry + cordThickness);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Draw mortar lines between cord rows
    ctx.strokeStyle = bg;
    ctx.lineWidth = Math.max(0.5, cordThickness * 0.06);
    for (let row = -2; row < numRows; row++) {
      const ry = row * cordThickness;
      if (ry < -cordThickness || ry > height + cordThickness) continue;
      ctx.beginPath();
      ctx.moveTo(0, ry);
      ctx.lineTo(width, ry);
      ctx.stroke();
    }
  },
};
