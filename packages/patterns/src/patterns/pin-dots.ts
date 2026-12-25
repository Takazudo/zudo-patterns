import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'dotSizeRatio',
    label: 'Dot Size Ratio',
    type: 'slider',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.12,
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
 * Tiny dense dots uniformly distributed across the canvas.
 * Very small radius relative to spacing creates the classic "pin-dot" look —
 * a subtle texture with minimal visual weight.
 */
// scheme-mode: semantic
export const pinDots: PatternGenerator = {
  name: 'pin-dots',
  displayName: 'Pin Dots',
  description: 'Tiny dense dots on a grid — subtle pin-dot texture background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dotSizeRatio = getParam(options, paramDefs, 'dotSizeRatio');
    const dotColorIndex = getParam(options, paramDefs, 'dotColorIndex');
    // Pin dots: very small radius, tight spacing
    const spacing = 10 / granularity;
    const radius = spacing * dotSizeRatio;

    // Center the dot lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    const dotColor = fgColors[Math.floor(dotColorIndex) % fgColors.length];
    ctx.fillStyle = dotColor;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing + ox;
        const cy = row * spacing + oy;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(radius, 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
