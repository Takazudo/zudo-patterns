import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'stoneSize',
    label: 'Stone Size',
    min: 18,
    max: 80,
    step: 1,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Edge Irregularity',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
];

/**
 * Crazy paving flagstones — irregular polygonal stone slabs fitted together with
 * mortar joints, the classic random-cut flagstone path. A square grid of points
 * is heavily jittered so each cell becomes an uneven quadrilateral slab; a thick
 * background mortar gap shows between insetted stones.
 */
// scheme-mode: semantic — bg = mortar, fgColors = stone tints
export const crazyPavingFlagstones: PatternGenerator = {
  name: 'crazy-paving-flagstones',
  displayName: 'Crazy Paving Flagstones',
  description: 'Irregular polygonal stone slabs with mortar joints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(12, getParam(options, paramDefs, 'stoneSize') / granularity);
    const jitter = getParam(options, paramDefs, 'jitter');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 5;
    const rows = Math.ceil(height / cell) + 5;

    // Precompute jittered vertex grid — bounded by cols*rows (≤ width*height).
    const jit: { x: number; y: number }[][] = [];
    for (let r = -2; r <= rows; r++) {
      const line: { x: number; y: number }[] = [];
      for (let c = -2; c <= cols; c++) {
        line.push({
          x: c * cell + ox + (rand() * 2 - 1) * cell * jitter,
          y: r * cell + oy + (rand() * 2 - 1) * cell * jitter,
        });
      }
      jit.push(line);
    }

    const inset = Math.max(1, cell * 0.1);
    for (let r = 0; r < jit.length - 1; r++) {
      for (let c = 0; c < jit[r].length - 1; c++) {
        const tint = rand();
        const tl = jit[r][c];
        const tr = jit[r][c + 1];
        const br = jit[r + 1][c + 1];
        const bl = jit[r + 1][c];
        const mx = (tl.x + br.x) / 2;
        const my = (tl.y + br.y) / 2;
        if (mx < -cell || mx > width + cell || my < -cell || my > height + cell) continue;
        const base = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        ctx.fillStyle = darken(base, 0.8 + tint * 0.3);
        ctx.beginPath();
        ctx.moveTo(tl.x + inset, tl.y + inset);
        ctx.lineTo(tr.x - inset, tr.y + inset);
        ctx.lineTo(br.x - inset, br.y - inset);
        ctx.lineTo(bl.x + inset, bl.y - inset);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
