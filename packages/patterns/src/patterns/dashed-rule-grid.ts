import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of grid cells across the shorter canvas axis.
  { type: 'slider', key: 'divisions', label: 'Divisions', min: 5, max: 22, step: 1, defaultValue: 11 },
  // Length of each dash as a fraction of the on/off period.
  { type: 'slider', key: 'dashRatio', label: 'Dash Ratio', min: 0.2, max: 0.8, step: 0.05, defaultValue: 0.5 },
  // Number of dash periods per grid cell edge.
  { type: 'slider', key: 'dashesPerCell', label: 'Dashes / Cell', min: 2, max: 8, step: 1, defaultValue: 4 },
  // Stroke weight of the dashed rules.
  { type: 'slider', key: 'weight', label: 'Line Weight', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  granularityParam({ label: 'Grid Scale' }),
];

/**
 * Dashed Rule Grid — a square grid drawn entirely in dashed rules. Both axes use
 * the same dash cadence so the dashes line up at intersections, giving a tidy
 * stitched-graph-paper look.
 */
// scheme-mode: semantic — bg field with dashed horizontal + vertical rules from the fg pool
export const dashedRuleGrid: PatternGenerator = {
  name: 'dashed-rule-grid',
  displayName: 'Dashed Rule Grid',
  description: 'Square grid drawn in evenly dashed rules that align at intersections',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'divisions');
    const dashRatio = getParam(options, paramDefs, 'dashRatio');
    const dashesPerCell = getParam(options, paramDefs, 'dashesPerCell');
    const weight = getParam(options, paramDefs, 'weight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / divisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const period = cell / dashesPerCell;
    const dash = period * dashRatio;

    const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.setLineDash([dash, period - dash]);
    // Align the dash phase to the grid origin so dashes meet at intersections.
    ctx.lineDashOffset = -oy;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox;
      if (x < -cell || x > width + cell) continue;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    ctx.lineDashOffset = -ox;
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy;
      if (y < -cell || y > height + cell) continue;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.setLineDash([]);
  },
};
