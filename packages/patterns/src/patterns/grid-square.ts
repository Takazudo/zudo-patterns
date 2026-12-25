import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 1,
  },
  {
    // rng-choice: which fg slot draws the grid lines
    type: 'select',
    key: 'colorIndex',
    label: 'Line Color (fg slot)',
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
    advanced: true,
  },
];

/**
 * Square cell grid lines — uniform axis-aligned grid over the canvas.
 * Clean, minimal square lattice with a single foreground line color.
 */
// scheme-mode: semantic
export const gridSquare: PatternGenerator = {
  name: 'grid-square',
  displayName: 'Grid Square',
  description: 'Clean square grid lines on a solid background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorIndex = Math.round(getParam(options, paramDefs, 'colorIndex'));

    // Cell size scaled by granularity — more granularity → smaller cells (denser grid)
    const cell = Math.max(width, height) / (12 * granularity);
    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // At granularity=1 the offset vanishes (identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
    ctx.lineWidth = lineWidth;
    ctx.setLineDash([]);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Vertical lines
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // Horizontal lines
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
