import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

// Fg color index options (0..6 covering the 7 fg palette slots)
const COLOR_IDX_OPTIONS = [0, 1, 2, 3, 4, 5, 6].map((v) => ({ value: v, label: `Color ${v + 1}` }));

const paramDefs: ParamDef[] = [
  {
    key: 'stripeWidth',
    label: 'Stripe Width (Granularity)',
    type: 'slider',
    min: 10,
    max: 120,
    step: 1,
    defaultValue: 40,
  },
  {
    // First alternating band color index into the shuffled fg palette
    key: 'colorA',
    label: 'Color A',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
  {
    // Second alternating band color index into the shuffled fg palette
    key: 'colorB',
    label: 'Color B',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
  {
    // Diagonal slope: amount rows shift per row as fraction of triangle width (0 = vertical bands, 1 = 45° diagonal)
    key: 'diagonalSlope',
    label: 'Diagonal Slope',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Alternating-color triangle bands — diagonal stripes made of back-to-back triangles,
 * creating a clean arrow/chevron-style band pattern across the canvas.
 */
// scheme-mode: semantic
export const triangleStripes: PatternGenerator = {
  name: 'triangle-stripes',
  displayName: 'Triangle Stripes',
  description: 'Alternating-color diagonal bands composed of repeating triangle shapes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const colorAIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorA')), fgColors.length - 1);
    const colorBIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorB')), fgColors.length - 1);
    const diagonalSlope = getParam(options, paramDefs, 'diagonalSlope');

    // Pick two alternating colors from the shuffled fg palette
    const colorA = fgColors[colorAIdx];
    const colorB = fgColors[colorBIdx];

    // Number of triangle columns needed to cover canvas diagonally
    const triW = stripeWidth;
    const triH = stripeWidth;

    // Anchor the stripe phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // triW === triH === stripeWidth; use oy for both Y and the diagonal row-X offset.
    const { ox } = centeredGridOrigin(width, height, triW);
    const { oy } = centeredGridOrigin(width, height, triH);
    const cols = Math.ceil((width + height) / triW) + 4;
    const rows = Math.ceil(height / triH) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Diagonal offset: shift x by row to create diagonal banding
        const x = col * triW + ox - row * triW * diagonalSlope;
        const y = row * triH + oy;

        const isEven = (col + row) % 2 === 0;
        ctx.fillStyle = isEven ? colorA : colorB;

        // Draw a parallelogram cell as two triangles (arrow/stripe effect)
        // Left triangle of band
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + triW, y);
        ctx.lineTo(x + triW / 2, y + triH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
