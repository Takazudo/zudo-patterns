import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'cellSize', label: 'Cell Size', type: 'slider', min: 16, max: 90, step: 2, defaultValue: 44 },
  { key: 'jitter', label: 'Jitter', type: 'slider', min: 0, max: 0.5, step: 0.02, defaultValue: 0.32 },
  { key: 'edgeWidth', label: 'Edge Width', type: 'slider', min: 0, max: 4, step: 0.25, defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Delaunay mesh weave — a jittered point grid split into a low-poly triangular
 * mesh (each quad cut into two triangles), every facet flat-shaded from the
 * palette to read like a faceted Delaunay tessellation. Granularity divides the
 * cell size. Grid over-scans; bounded by grid cell count, no per-pixel work.
 */
// scheme-mode: semantic — bg + triangular facet colors from fg pool
export const delaunayMeshWeave: PatternGenerator = {
  name: 'delaunay-mesh-weave',
  displayName: 'Delaunay Mesh Weave',
  description: 'Low-poly triangular mesh from a jittered point grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(8, getParam(options, paramDefs, 'cellSize') / granularity);
    const jitter = getParam(options, paramDefs, 'jitter');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');

    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    // Build a jittered point lattice (one extra row/col so the mesh covers edges).
    const px: number[][] = [];
    const py: number[][] = [];
    for (let r = 0; r <= rows; r++) {
      px[r] = [];
      py[r] = [];
      for (let c = 0; c <= cols; c++) {
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        px[r][c] = (c - 1) * cell + jx;
        py[r][c] = (r - 1) * cell + jy;
      }
    }

    if (edgeWidth > 0) {
      ctx.lineWidth = edgeWidth;
      ctx.strokeStyle = bg;
      ctx.lineJoin = 'round';
    }

    let ti = 0;
    const tri = (
      ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
    ): void => {
      ctx.fillStyle = fgColors[ti % fgColors.length];
      ti++;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineTo(cx, cy);
      ctx.closePath();
      ctx.fill();
      if (edgeWidth > 0) ctx.stroke();
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Split each quad into two triangles, alternating the diagonal.
        const diag = (r + c) % 2 === 0;
        if (diag) {
          tri(px[r][c], py[r][c], px[r][c + 1], py[r][c + 1], px[r + 1][c], py[r + 1][c]);
          tri(px[r][c + 1], py[r][c + 1], px[r + 1][c + 1], py[r + 1][c + 1], px[r + 1][c], py[r + 1][c]);
        } else {
          tri(px[r][c], py[r][c], px[r][c + 1], py[r][c + 1], px[r + 1][c + 1], py[r + 1][c + 1]);
          tri(px[r][c], py[r][c], px[r + 1][c + 1], py[r + 1][c + 1], px[r + 1][c], py[r + 1][c]);
        }
      }
    }
  },
};
