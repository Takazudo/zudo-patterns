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
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * Harlequin diamonds — the classic two-tone harlequin lozenge tiling,
 * a diagonal checkerboard of diamonds. Alternating diamonds take
 * alternating foreground colors for the diamond-checkerboard effect.
 */
// scheme-mode: semantic — bg + two-tone diamond fills from fg pool
export const harlequinDiamondTiling: PatternGenerator = {
  name: 'harlequin-diamond-tiling',
  displayName: 'Harlequin Diamond Tiling',
  description: 'Classic harlequin two-tone diamond lozenge tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const dW = (width / columns) / granularity;
    const dH = dW * 1.6; // tall lozenge
    const cell = Math.min(dW, dH);

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Two harlequin tones — pick two distinct fg colors, consume rand() unconditionally.
    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = Math.floor(rand() * fgColors.length);
    const toneA = fgColors[aIdx % fgColors.length];
    const toneB = fgColors[(bIdx + 1) % fgColors.length];

    const cols = Math.ceil(width / dW) + 4;
    const rows = Math.ceil(height / (dH / 2)) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Offset every other row by half a diamond.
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
  },
};
