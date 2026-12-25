import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'pinch',
    label: 'Point Sharpness',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.24,
  },
  granularityParam(),
];

/**
 * Four-point star weave — sharp four-pointed compass stars on a staggered grid.
 * Alternate rows are offset by half a cell so the points interlock into a
 * woven lattice. Point sharpness controls the inner pinch radius.
 */
// scheme-mode: semantic — bg + star fills from fg pool
export const fourPointStarWeave: PatternGenerator = {
  name: 'four-point-star-weave',
  displayName: 'Four Point Star Weave',
  description: 'Staggered grid of sharp four-pointed compass stars that interlock',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const pinch = getParam(options, paramDefs, 'pinch');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const outer = cell * 0.5;
    const inner = outer * pinch;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // stagger odd rows by half a cell to weave the points
        const stagger = (row & 1) === 0 ? 0 : cell / 2;
        const cx = col * cell + ox + cell / 2 + stagger;
        const cy = row * cell + oy + cell / 2;

        const colorIndex = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.fillStyle = fgColors[colorIndex % fgColors.length];
        ctx.beginPath();
        for (let p = 0; p < 8; p++) {
          const r = p % 2 === 0 ? outer : inner;
          const ang = -Math.PI / 2 + (p * Math.PI) / 4;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
