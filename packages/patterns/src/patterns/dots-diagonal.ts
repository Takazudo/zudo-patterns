import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'dotRadius',
    label: 'Dot Radius',
    type: 'slider',
    min: 2,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'spacingRatio',
    label: 'Spacing Ratio',
    type: 'slider',
    min: 2,
    max: 6,
    step: 0.1,
    defaultValue: 3.2,
  },
  {
    key: 'dotColorIndex',
    label: 'Dot Color',
    type: 'select',
    options: [
      { value: 0, label: 'Color 1' },
      { value: 1, label: 'Color 2' },
      { value: 2, label: 'Color 3' },
      { value: 3, label: 'Color 4' },
      { value: 4, label: 'Color 5' },
      { value: 5, label: 'Color 6' },
      { value: 6, label: 'Color 7' },
    ],
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Dots arranged on a diagonal (45°) lattice.
 * The grid is rotated 45 degrees so rows of dots run diagonally,
 * creating a dynamic, off-axis dot pattern.
 */
// scheme-mode: semantic
export const dotsDiagonal: PatternGenerator = {
  name: 'dots-diagonal',
  displayName: 'Dots Diagonal',
  description: 'Dots on a 45° diagonal lattice — off-axis dot grid pattern',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRadius = getParam(options, paramDefs, 'dotRadius');
    const spacingRatio = getParam(options, paramDefs, 'spacingRatio');
    const dotColorIndex = getParam(options, paramDefs, 'dotColorIndex');
    const radius = baseRadius / granularity;
    // Diagonal lattice: spacing along each axis
    const spacing = radius * spacingRatio;

    // Build a diagonal lattice using two basis vectors at 45°
    // bv1 = (spacing, spacing), bv2 = (spacing, -spacing)
    // This places dots at positions i*bv1 + j*bv2
    const bv1x = spacing;
    const bv1y = spacing;
    const bv2x = spacing;
    const bv2y = -spacing;

    // Center the lattice origin so granularity scales symmetrically from the canvas
    // center. centeredGridOrigin gives the phase offset that lands the nearest
    // lattice line on the canvas center; adding (width/2, height/2) shifts the
    // basis-vector origin from (0,0) to the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, spacing);
    const originX = width / 2 + ox;
    const originY = height / 2 + oy;

    // Determine iteration bounds to cover canvas with overscan
    const diagonal = Math.sqrt(width * width + height * height);
    const count = Math.ceil(diagonal / spacing) + 4;

    const dotColor = fgColors[Math.floor(dotColorIndex) % fgColors.length];
    ctx.fillStyle = dotColor;

    for (let i = -count; i < count; i++) {
      for (let j = -count; j < count; j++) {
        const cx = i * bv1x + j * bv2x + originX;
        const cy = i * bv1y + j * bv2y + originY;
        // Skip far-offscreen dots
        if (cx < -radius * 2 - width || cx > width + radius * 2 + width) continue;
        if (cy < -radius * 2 - height || cy > height + radius * 2 + height) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
