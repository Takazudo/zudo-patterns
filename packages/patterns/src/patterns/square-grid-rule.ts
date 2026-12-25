import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1,
    advanced: true,
  },
];

/**
 * Square grid rule — a plain even square lattice of equally weighted ruled lines.
 * The canonical grid: uniform horizontal + vertical strokes forming square cells.
 */
// scheme-mode: semantic
export const squareGridRule: PatternGenerator = {
  name: 'square-grid-rule',
  displayName: 'Square Grid Rule',
  description: 'Even square lattice of uniformly weighted ruled grid lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cell = Math.max(width, height) / (divisions * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Seed-pick the line color unconditionally for PRNG stability.
    const lineColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.setLineDash([]);
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = lineWidth;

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
