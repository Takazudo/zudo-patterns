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
    max: 4,
    step: 0.5,
    defaultValue: 1,
  },
  {
    // rng-choice: which fg slot draws the diagonal lines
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
 * Grid Diagonal — 45° diamond lattice formed by crossing diagonal lines.
 * Two sets of parallel lines at +45° and -45° creating rotated square cells.
 */
// scheme-mode: semantic
export const gridDiagonal: PatternGenerator = {
  name: 'grid-diagonal',
  displayName: 'Grid Diagonal',
  description: '45° diamond lattice — two sets of diagonal lines crossing at right angles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorIndex = Math.round(getParam(options, paramDefs, 'colorIndex'));

    // Spacing between parallel diagonal lines
    const spacing = Math.max(width, height) / (12 * granularity);
    const diag = Math.sqrt(width * width + height * height);
    const lineCount = Math.ceil(diag / spacing) + 4;
    // Anchor the diagonal grid phase about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". Use ox to phase-align the x-offset so the line
    // nearest the canvas center passes through it. At granularity=1 ox vanishes.
    const { ox } = centeredGridOrigin(width, height, spacing);

    ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
    ctx.lineWidth = lineWidth;
    ctx.setLineDash([]);

    // +45° lines (top-left to bottom-right)
    for (let i = -lineCount; i < lineCount; i++) {
      const offset = i * spacing + ox;
      ctx.beginPath();
      ctx.moveTo(offset - diag, -diag);
      ctx.lineTo(offset + diag, diag);
      ctx.stroke();
    }

    // -45° lines (top-right to bottom-left)
    for (let i = -lineCount; i < lineCount; i++) {
      const offset = i * spacing + ox;
      ctx.beginPath();
      ctx.moveTo(width - offset + diag, -diag);
      ctx.lineTo(width - offset - diag, diag);
      ctx.stroke();
    }
  },
};
