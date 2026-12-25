import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { COLOR_OFFSET_OPTIONS, setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the per-cell color cycling start position; varies by seed.
  },
  {
    key: 'circleRadius',
    label: 'Circle Radius',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.42,
    // Circle radius as fraction of cell; 0.42 matches original hardcoded constant.
    advanced: true,
  },
];

/**
 * Circles Grid — a regular grid of outline circles, one per cell.
 * Clean, geometric, evenly spaced.
 */
// scheme-mode: semantic
export const circlesGrid: PatternGenerator = {
  name: 'circles-grid',
  displayName: 'Circles Grid',
  description: 'Regular grid of outline circles, clean and geometric',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth');
    const circleRadiusFactor = getParam(options, paramDefs, 'circleRadius');
    const radius = cell * circleRadiusFactor;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the circle lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        if (cx + radius < -lw || cx - radius > width + lw ||
            cy + radius < -lw || cy - radius > height + lw) continue;

        ctx.strokeStyle = pick(col + row * cols);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
