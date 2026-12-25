import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lighten, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Shard Size',
    min: 10,
    max: 48,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Crack Jitter',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.25,
  },
];

/**
 * Glass mosaic shards — irregular four-sided glass tiles. A square grout grid is
 * jittered at every vertex so cells become uneven quadrilaterals (broken-glass
 * smalti); a lit corner highlight gives each shard a glassy sheen.
 */
// scheme-mode: semantic — bg = grout, fgColors = glass tints
export const glassMosaicShards: PatternGenerator = {
  name: 'glass-mosaic-shards',
  displayName: 'Glass Mosaic Shards',
  description: 'Jittered quadrilateral glass smalti with grout and sheen',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(8, getParam(options, paramDefs, 'cellSize') / granularity);
    const jitter = getParam(options, paramDefs, 'jitter');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 5;
    const rows = Math.ceil(height / cell) + 5;

    // Precompute jittered vertex grid — bounded by cols*rows (≤ width*height).
    const jx = (c: number, r: number) => c * cell + ox + (rand() * 2 - 1) * cell * jitter;
    const jit: { x: number; y: number }[][] = [];
    for (let r = -2; r <= rows; r++) {
      const line: { x: number; y: number }[] = [];
      for (let c = -2; c <= cols; c++) {
        line.push({ x: jx(c, r), y: r * cell + oy + (rand() * 2 - 1) * cell * jitter });
      }
      jit.push(line);
    }

    const inset = Math.max(0.5, cell * 0.06);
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
        ctx.fillStyle = base;
        ctx.beginPath();
        ctx.moveTo(tl.x + inset, tl.y + inset);
        ctx.lineTo(tr.x - inset, tr.y + inset);
        ctx.lineTo(br.x - inset, br.y - inset);
        ctx.lineTo(bl.x + inset, bl.y - inset);
        ctx.closePath();
        ctx.fill();
        // Glassy corner highlight.
        ctx.fillStyle = lighten(base, 0.4);
        ctx.beginPath();
        ctx.moveTo(tl.x + inset, tl.y + inset);
        ctx.lineTo((tl.x + tr.x) / 2, (tl.y + tr.y) / 2);
        ctx.lineTo(mx, my);
        ctx.lineTo((tl.x + bl.x) / 2, (tl.y + bl.y) / 2);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
