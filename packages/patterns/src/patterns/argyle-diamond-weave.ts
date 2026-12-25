import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Columns',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'stitchWidth',
    label: 'Overstitch Width',
    min: 0.01,
    max: 0.1,
    step: 0.005,
    defaultValue: 0.03,
  },
  granularityParam(),
];

/**
 * Argyle — the knitwear argyle pattern: a diagonal lattice of tall diamonds
 * in two alternating tones with thin diagonal overstitch lines crossing the
 * field. Diamonds and stitches pull from the foreground pool.
 */
// scheme-mode: semantic — bg + argyle diamonds + overstitch from fg pool
export const argyleDiamondWeave: PatternGenerator = {
  name: 'argyle-diamond-weave',
  displayName: 'Argyle Diamond Weave',
  description: 'Knitwear argyle: tall two-tone diamonds with diagonal overstitch',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const stitchWidth = getParam(options, paramDefs, 'stitchWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const dW = (width / columns) / granularity;
    const dH = dW * 1.7;
    const cell = Math.min(dW, dH);

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Two diamond tones + stitch tone — rand() consumed unconditionally.
    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = Math.floor(rand() * fgColors.length);
    const sIdx = Math.floor(rand() * fgColors.length);
    const toneA = fgColors[aIdx % fgColors.length];
    const toneB = fgColors[(bIdx + 1) % fgColors.length];
    const stitch = fgColors[(sIdx + 2) % fgColors.length];

    const cols = Math.ceil(width / dW) + 4;
    const rows = Math.ceil(height / (dH / 2)) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * dW + (row & 1 ? dW / 2 : 0) + ox;
        const cy = row * (dH / 2) + oy;
        const checker = (col + row) & 1;
        ctx.fillStyle = checker ? toneA : toneB;
        ctx.beginPath();
        ctx.moveTo(cx, cy - dH / 2);
        ctx.lineTo(cx + dW / 2, cy);
        ctx.lineTo(cx, cy + dH / 2);
        ctx.lineTo(cx - dW / 2, cy);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Diagonal overstitch lines crossing both ways.
    ctx.strokeStyle = stitch;
    ctx.lineWidth = Math.max(0.5, cell * stitchWidth);
    ctx.setLineDash([cell * 0.18, cell * 0.12]);
    const span = cols + rows + 4;
    for (let d = -span; d < span; d++) {
      ctx.beginPath();
      ctx.moveTo(d * dW + ox, oy - 2 * dH);
      ctx.lineTo(d * dW + (rows + 4) * (dW / 2) + ox, (rows + 2) * (dH / 2) + oy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(d * dW + ox, oy - 2 * dH);
      ctx.lineTo(d * dW - (rows + 4) * (dW / 2) + ox, (rows + 2) * (dH / 2) + oy);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  },
};
