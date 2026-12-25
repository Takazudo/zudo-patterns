import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    key: 'dotRatio',
    label: 'Dot Size',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.35,
  },
  {
    key: 'colorDirection',
    label: 'Color Direction',
    type: 'select',
    options: [
      { value: 0, label: 'Horizontal' },
      { value: 1, label: 'Vertical' },
      { value: 2, label: 'Diagonal' },
    ],
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Dot Gradient Field — a dot grid where each dot's color steps through the
 * palette by position, sweeping the foreground colors across the field.
 */
// scheme-mode: indexed
export const dotGradientField: PatternGenerator = {
  name: 'dot-gradient-field',
  displayName: 'Dot Gradient Field',
  description: 'Dot grid where each dot color steps through the palette by position',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const dotRatio = getParam(options, paramDefs, 'dotRatio');
    const colorDirection = Math.floor(getParam(options, paramDefs, 'colorDirection'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const radius = Math.max(0.5, cell * dotRatio);

    // Center the dot lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Per-dot rand() draw kept unconditional for PRNG stability.
        rand();

        let step: number;
        if (colorDirection === 0) {
          step = col;
        } else if (colorDirection === 1) {
          step = row;
        } else {
          step = col + row;
        }
        const idx = ((step % fgColors.length) + fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[idx];

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
