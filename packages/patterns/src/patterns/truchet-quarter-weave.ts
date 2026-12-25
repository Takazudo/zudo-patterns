import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Quarter-arc weave Truchet — each tile carries a pair of nested quarter-arc
 * bands in one of two orientations, drawn as multiple concentric strokes so the
 * arcs read as ribboned, woven cables threading continuously across the grid.
 */
// scheme-mode: semantic — bg + ribbon colors from fg pool
export const truchetQuarterWeave: PatternGenerator = {
  name: 'truchet-quarter-weave',
  displayName: 'Truchet Quarter Weave',
  description: 'Nested quarter-arc Truchet ribbons forming woven cables',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const bandWidthFrac = getParam(options, paramDefs, 'bandWidth');
    const bandCount = Math.max(1, Math.round(getParam(options, paramDefs, 'bandCount')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineCap = 'butt';
    const lw = Math.max(1, (cell * bandWidthFrac) / bandCount);
    ctx.lineWidth = lw;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const flip = rand() < 0.5;
        const baseIdx = ((row * 7 + col) % fgColors.length + fgColors.length) % fgColors.length;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const r = cell / 2;
        const spread = cell * bandWidthFrac;
        for (let b = 0; b < bandCount; b++) {
          const t = bandCount === 1 ? 0 : b / (bandCount - 1) - 0.5;
          const rr = r + t * spread;
          ctx.strokeStyle = fgColors[(baseIdx + b) % fgColors.length];
          ctx.beginPath();
          if (flip) {
            ctx.arc(x, y, rr, 0, Math.PI / 2);
            ctx.moveTo(x + cell + rr - r, y + cell);
            ctx.arc(x + cell, y + cell, rr, Math.PI, Math.PI * 1.5);
          } else {
            ctx.arc(x + cell, y, rr, Math.PI / 2, Math.PI);
            ctx.moveTo(x + rr, y + cell);
            ctx.arc(x, y + cell, rr, Math.PI * 1.5, Math.PI * 2);
          }
          ctx.stroke();
        }
      }
    }
  },
};
