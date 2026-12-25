import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 4, max: 16, step: 1, defaultValue: 8 },
  granularityParam(),
];

// scheme-mode: semantic
export const triangleStripeWeave: PatternGenerator = {
  name: 'triangle-stripe-weave',
  displayName: 'Triangle Stripe Weave',
  description: 'Diagonal stripes composed of small triangles creating a woven basket-like visual',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const stripeWidth = Math.round(getParam(options, paramDefs, 'stripeWidth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / (stripeWidth * 4)) * granularity;

    // Consume rand unconditionally for 3 color picks
    const c0 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c1 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c2 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.save();
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const xBase = col * cell + ox;
        const yBase = row * cell + oy;

        // Determine stripe band by diagonal coordinate
        const diag = (col + row) % stripeWidth;
        const bandIdx = ((Math.floor(diag / (stripeWidth / 3)) % 3) + 3) % 3;
        const color = bandIdx === 0 ? c0 : bandIdx === 1 ? c1 : c2;

        // Up-pointing triangle
        ctx.beginPath();
        ctx.moveTo(xBase, yBase + cell);
        ctx.lineTo(xBase + cell * 0.5, yBase);
        ctx.lineTo(xBase + cell, yBase + cell);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();

        // Down-pointing triangle offset below
        const diagAlt = (col + row + 1) % stripeWidth;
        const bandIdxAlt = ((Math.floor(diagAlt / (stripeWidth / 3)) % 3) + 3) % 3;
        const colorAlt = bandIdxAlt === 0 ? c0 : bandIdxAlt === 1 ? c1 : c2;

        ctx.beginPath();
        ctx.moveTo(xBase, yBase + cell);
        ctx.lineTo(xBase + cell, yBase + cell);
        ctx.lineTo(xBase + cell * 0.5, yBase + cell * 2);
        ctx.closePath();
        ctx.fillStyle = colorAlt;
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
