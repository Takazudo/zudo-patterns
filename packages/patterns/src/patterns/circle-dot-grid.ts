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
    label: 'Ring Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    key: 'dotSize',
    label: 'Dot Size',
    type: 'slider',
    min: 0.05,
    max: 0.35,
    step: 0.02,
    defaultValue: 0.12,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the ring/dot color cycling; varies by seed.
  },
  {
    key: 'ringRadius',
    label: 'Ring Radius',
    type: 'slider',
    min: 0.2,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.42,
    // Ring radius as fraction of cell; 0.42 matches original hardcoded constant.
    advanced: true,
  },
];

/**
 * Circle Dot Grid — a regular grid of rings each with a filled dot at the center.
 * Combines an outline circle with a center dot marker in each cell.
 */
// scheme-mode: semantic
export const circleDotGrid: PatternGenerator = {
  name: 'circle-dot-grid',
  displayName: 'Circle Dot Grid',
  description: 'Grid of outline rings each with a filled center dot',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth');
    const dotFactor = getParam(options, paramDefs, 'dotSize');
    const ringRadiusFactor = getParam(options, paramDefs, 'ringRadius');
    const radius = cell * ringRadiusFactor;
    const dotRadius = cell * dotFactor;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        if (cx + radius < -cell || cx - radius > width + cell ||
            cy + radius < -cell || cy - radius > height + cell) continue;

        const ringColor = pick(col * 2 + row * cols);
        const dotColor = pick(col * 2 + row * cols + 1);

        // Outer ring
        ctx.strokeStyle = ringColor;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();

        // Center dot
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(cx, cy, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
