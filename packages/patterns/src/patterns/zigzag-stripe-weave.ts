import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'apexCount',
    label: 'Apex Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.35,
    advanced: true,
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

/**
 * Zigzag Stripe Weave — thin zigzag stripes drawn as outlined ribbons.
 *
 * Each row is a stroked zigzag line whose thickness is a fraction of the row
 * height, leaving the background visible between stripes so they read as woven.
 */
// scheme-mode: semantic — bg + zigzag stripe colors from fg pool
export const zigzagStripeWeave: PatternGenerator = {
  name: 'zigzag-stripe-weave',
  displayName: 'Zigzag Stripe Weave',
  description: 'Thin stroked zigzag stripes spaced across the canvas like a weave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const apexCount = Math.max(2, Math.round(getParam(options, paramDefs, 'apexCount')));
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) / granularity;
    const segW = width / apexCount;
    const amp = rowH * 0.45;

    const rows = Math.ceil(height / rowH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, rowH * lineWidthFrac);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowH + rowH / 2;
      ctx.strokeStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(-segW, cy + amp);
      for (let a = -1; a <= apexCount; a++) {
        ctx.lineTo((a + 0.5) * segW, cy - amp);
        ctx.lineTo((a + 1) * segW, cy + amp);
      }
      ctx.stroke();
    }
  },
};
