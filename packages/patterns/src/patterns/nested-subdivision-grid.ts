import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'coarseDivisions',
    label: 'Coarse Divisions',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'subDivisions',
    label: 'Sub Divisions',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'subAlpha',
    label: 'Sub-grid Opacity',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.35,
    advanced: true,
  },
];

/**
 * Nested subdivision grid — a bold coarse grid whose every cell is further divided by
 * a fainter sub-grid, producing a hierarchical / quadtree-like nested lattice.
 * Both the coarse and sub-grid lines are drawn unconditionally.
 */
// scheme-mode: semantic
export const nestedSubdivisionGrid: PatternGenerator = {
  name: 'nested-subdivision-grid',
  displayName: 'Nested Subdivision Grid',
  description: 'A bold coarse grid whose cells are subdivided by a fainter nested sub-grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const coarseDivisions = Math.round(getParam(options, paramDefs, 'coarseDivisions'));
    const subDivisions = Math.round(getParam(options, paramDefs, 'subDivisions'));
    const subAlpha = getParam(options, paramDefs, 'subAlpha');

    const coarse = Math.max(width, height) / (coarseDivisions * granularity);
    const sub = coarse / subDivisions;
    const { ox, oy } = centeredGridOrigin(width, height, coarse);

    // Unconditional seed pick for coarse vs sub color.
    const pick = Math.floor(rand() * fgColors.length);
    const coarseColor = fgColors[pick % fgColors.length];
    const subColor = withAlpha(fgColors[(pick + 1) % fgColors.length] ?? coarseColor, subAlpha);

    const cols = Math.ceil(width / coarse) + 4;
    const rows = Math.ceil(height / coarse) + 4;

    ctx.setLineDash([]);

    // Sub-grid (faint, every sub line).
    ctx.strokeStyle = subColor;
    ctx.lineWidth = 0.5;
    const subCols = Math.ceil(width / sub) + 4 * subDivisions;
    const subRows = Math.ceil(height / sub) + 4 * subDivisions;
    for (let c = -2 * subDivisions; c < subCols; c++) {
      const x = c * sub + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2 * subDivisions; r < subRows; r++) {
      const y = r * sub + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Coarse grid (bold).
    ctx.strokeStyle = coarseColor;
    ctx.lineWidth = 1.75;
    for (let c = -2; c < cols; c++) {
      const x = c * coarse + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows; r++) {
      const y = r * coarse + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
