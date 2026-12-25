import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of houndstooth teeth across the canvas at granularity 1.
  { type: 'slider', key: 'toothCount', label: 'Tooth Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Length of the jagged tooth notch as a fraction of the cell.
  { type: 'slider', key: 'notch', label: 'Notch Length', min: 0.25, max: 0.6, step: 0.05, defaultValue: 0.4 },
  // Granularity scales the tooth size (tiling).
  granularityParam({ label: 'Tooth Size' }),
];

/**
 * Houndstooth Tooth Grid — the broken-check houndstooth motif: each cell is a
 * solid block with notched corners that interlock with neighbours, producing
 * the four-pointed dogtooth silhouette across the field.
 */
// scheme-mode: minimal-2 — fg teeth over bg
export const houndstoothToothGrid: PatternGenerator = {
  name: 'houndstooth-tooth-grid',
  displayName: 'Houndstooth Tooth Grid',
  description: 'Broken-check houndstooth teeth interlocking into the classic dogtooth silhouette',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const toothCount = Math.round(getParam(options, paramDefs, 'toothCount'));
    const notch = getParam(options, paramDefs, 'notch');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Seeded tooth color (consume rand() unconditionally).
    const pick = Math.floor(rand() * fgColors.length);
    const fg = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / toothCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const n = cell * notch;

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Solid blocks only on the houndstooth "on" cells (checker parity).
        if ((row + col) % 2 !== 0) continue;
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        // Block body plus two interlocking tooth tabs (toward +x and +y neighbours).
        ctx.fillRect(x, y, cell, cell);
        ctx.beginPath();
        ctx.moveTo(x + cell, y);
        ctx.lineTo(x + cell + n, y);
        ctx.lineTo(x + cell, y + n);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x, y + cell);
        ctx.lineTo(x, y + cell + n);
        ctx.lineTo(x + n, y + cell);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
