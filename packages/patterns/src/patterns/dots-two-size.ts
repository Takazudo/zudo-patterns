import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'largeDotRadius',
    label: 'Large Dot Radius',
    type: 'slider',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'smallDotRadius',
    label: 'Small Dot Radius',
    type: 'slider',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'spacingRatio',
    label: 'Spacing Ratio',
    type: 'slider',
    min: 2,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Alternating big and small dots arranged in a regular grid.
 * Large dots and small dots trade positions in a checkerboard-style layout,
 * creating visual rhythm through size contrast.
 */
// scheme-mode: semantic
export const dotsTwoSize: PatternGenerator = {
  name: 'dots-two-size',
  displayName: 'Dots Two Size',
  description: 'Alternating large and small dots on a grid — two-size dot rhythm',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseLarge = getParam(options, paramDefs, 'largeDotRadius');
    const baseSmall = getParam(options, paramDefs, 'smallDotRadius');
    const spacingRatio = getParam(options, paramDefs, 'spacingRatio');
    const largeR = baseLarge / granularity;
    const smallR = baseSmall / granularity;
    const spacing = largeR * spacingRatio;

    // Center the dot lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing + ox;
        const cy = row * spacing + oy;
        // Alternate large/small in a checkerboard pattern
        const isLarge = (row + col) % 2 === 0;
        ctx.fillStyle = isLarge ? fgColors[0] : fgColors[1 % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, isLarge ? largeR : smallR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
