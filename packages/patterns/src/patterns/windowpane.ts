import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'lineWeight',
    label: 'Line Weight',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  {
    // rng-choice: which fg slot draws the window frame lines
    type: 'select',
    key: 'colorIndex',
    label: 'Frame Color (fg slot)',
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
 * Windowpane — wide square frames with thick lines and large cells.
 * Minimal, architectural grid with bold window-frame proportions.
 */
// scheme-mode: semantic
export const windowpane: PatternGenerator = {
  name: 'windowpane',
  displayName: 'Windowpane',
  description: 'Wide square frames with thick lines and large cells — architectural grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const colorIndex = Math.round(getParam(options, paramDefs, 'colorIndex'));

    // Large cells — windowpane has fewer, bigger cells than grid-square
    const cell = Math.max(width, height) / (4 * granularity);
    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // At granularity=1 the offset vanishes (identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
    ctx.lineWidth = lineWeight;
    ctx.setLineDash([]);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
