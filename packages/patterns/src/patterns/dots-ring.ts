import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'dotRadius',
    label: 'Ring Radius',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  {
    key: 'spacingRatio',
    label: 'Spacing Ratio',
    type: 'slider',
    min: 2,
    max: 6,
    step: 0.1,
    defaultValue: 3.5,
  },
  granularityParam(),
];

/**
 * Donut / outline dots — stroked circles (rings) arranged on a regular grid.
 * The hollow centre keeps the background visible, giving a lighter, more delicate
 * look than filled polka dots.
 */
// scheme-mode: semantic
export const dotsRing: PatternGenerator = {
  name: 'dots-ring',
  displayName: 'Dots Ring',
  description: 'Stroked ring/donut dots on a grid — hollow circle dot pattern',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRadius = getParam(options, paramDefs, 'dotRadius');
    const lw = getParam(options, paramDefs, 'lineWidth');
    const spacingRatio = getParam(options, paramDefs, 'spacingRatio');
    const radius = baseRadius / granularity;
    const spacing = (radius + lw) * spacingRatio;

    // Center the dot lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lw;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing + ox;
        const cy = row * spacing + oy;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
