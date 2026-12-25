import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'dotRadius',
    label: 'Dot Radius',
    type: 'slider',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'crossSize',
    label: 'Cross Size',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'spacingRatio',
    label: 'Spacing Ratio',
    type: 'slider',
    min: 2.5,
    max: 8,
    step: 0.1,
    defaultValue: 4,
  },
  {
    key: 'crossThicknessRatio',
    label: 'Cross Thickness',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * Dots with a tiny plus/cross mark at each grid node.
 * Each position has a filled circle overlaid with a small crosshair,
 * giving a grid-registration feel to the dot pattern.
 */
// scheme-mode: semantic
export const dotsGridCross: PatternGenerator = {
  name: 'dots-grid-cross',
  displayName: 'Dots Grid Cross',
  description: 'Dots with a small plus/cross at each grid node — registration-mark dot pattern',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRadius = getParam(options, paramDefs, 'dotRadius');
    const baseCross = getParam(options, paramDefs, 'crossSize');
    const spacingRatio = getParam(options, paramDefs, 'spacingRatio');
    const crossThicknessRatio = getParam(options, paramDefs, 'crossThicknessRatio');
    const radius = baseRadius / granularity;
    const crossHalf = baseCross / granularity;
    const spacing = radius * spacingRatio;

    // Center the dot lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing + ox;
        const cy = row * spacing + oy;

        // Draw filled dot
        ctx.fillStyle = fgColors[0];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        // Draw cross overlay in second color
        ctx.strokeStyle = fgColors[1 % fgColors.length];
        ctx.lineWidth = Math.max(1, radius * crossThicknessRatio);
        ctx.beginPath();
        ctx.moveTo(cx - crossHalf, cy);
        ctx.lineTo(cx + crossHalf, cy);
        ctx.moveTo(cx, cy - crossHalf);
        ctx.lineTo(cx, cy + crossHalf);
        ctx.stroke();
      }
    }
  },
};
