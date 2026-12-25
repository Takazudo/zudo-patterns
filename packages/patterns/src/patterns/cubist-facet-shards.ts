import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Facet Density',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'warp',
    label: 'Vertex Warp',
    min: 0,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Edge Width',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1.25,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Cubist Facet Shards — analytical-cubism faceted plane breakup.
 *
 * A grid of quad cells is split into two triangular shards along a randomly
 * flipped diagonal, with every shared vertex warped off-grid so the faceted
 * planes interlock at irregular angles — the fractured, multi-view geometry of
 * Braque/Picasso analytical cubism. Granularity scales the facet grid.
 */
// scheme-mode: semantic — bg + facet fills from fg pool, edges in bg tone
export const cubistFacetShards: PatternGenerator = {
  name: 'cubist-facet-shards',
  displayName: 'Cubist Facet Shards',
  description:
    'Analytical-cubism faceted planes: a warped grid fractured into interlocking triangular shards at irregular angles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const warp = getParam(options, paramDefs, 'warp');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseCell = Math.max(width, height) / cells;
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Pre-build a warped vertex grid so adjacent shards share displaced corners.
    const gridCols = cols + 1;
    const gridRows = rows + 1;
    const vx: number[][] = [];
    const vy: number[][] = [];
    const maxWarp = cell * 0.5 * warp;
    for (let r = 0; r <= gridRows; r++) {
      vx[r] = [];
      vy[r] = [];
      for (let c = 0; c <= gridCols; c++) {
        const baseX = (c - 2) * cell;
        const baseY = (r - 2) * cell;
        vx[r][c] = baseX + (rand() * 2 - 1) * maxWarp;
        vy[r][c] = baseY + (rand() * 2 - 1) * maxWarp;
      }
    }

    if (edgeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = edgeWidth;
      ctx.strokeStyle = bg;
    }

    const fillShard = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      dx: number,
      dy: number,
      color: string,
    ): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineTo(dx, dy);
      ctx.closePath();
      ctx.fill();
      if (edgeWidth > 0) ctx.stroke();
    };

    for (let r = 0; r < gridRows; r++) {
      for (let c = 0; c < gridCols; c++) {
        const x0 = vx[r][c];
        const y0 = vy[r][c];
        const x1 = vx[r][c + 1];
        const y1 = vy[r][c + 1];
        const x2 = vx[r + 1][c + 1];
        const y2 = vy[r + 1][c + 1];
        const x3 = vx[r + 1][c];
        const y3 = vy[r + 1][c];

        const flip = rand() < 0.5;
        const colorPick = Math.floor(rand() * fgColors.length);
        const cA = fgColors[colorPick % fgColors.length];
        const cB = fgColors[(colorPick + 3) % fgColors.length];

        if (flip) {
          // diagonal from top-left (0) to bottom-right (2)
          fillShard(x0, y0, x1, y1, x2, y2, cA);
          fillShard(x0, y0, x2, y2, x3, y3, cB);
        } else {
          // diagonal from top-right (1) to bottom-left (3)
          fillShard(x0, y0, x1, y1, x3, y3, cA);
          fillShard(x1, y1, x2, y2, x3, y3, cB);
        }
      }
    }
  },
};
