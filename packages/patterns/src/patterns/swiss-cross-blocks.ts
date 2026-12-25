import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of Swiss-cross blocks across the canvas at granularity 1.
  { type: 'slider', key: 'blockCount', label: 'Block Count', min: 4, max: 14, step: 1, defaultValue: 7 },
  // Cross arm length as a fraction of the block (Swiss 7:6 proportion ≈ 0.35).
  { type: 'slider', key: 'armLength', label: 'Arm Length', min: 0.25, max: 0.42, step: 0.01, defaultValue: 0.35 },
  // Granularity scales the block size (tiling).
  granularityParam({ label: 'Block Size' }),
];

/**
 * Swiss Cross Blocks — solid square blocks each carrying a centered Swiss cross
 * cut out in the background color (knockout), the flag-style cross-in-square.
 */
// scheme-mode: minimal-2 — fg block with bg-color cross knockout
export const swissCrossBlocks: PatternGenerator = {
  name: 'swiss-cross-blocks',
  displayName: 'Swiss Cross Blocks',
  description: 'Solid blocks each carrying a centered Swiss cross knockout',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const blockCount = Math.round(getParam(options, paramDefs, 'blockCount'));
    const armLength = getParam(options, paramDefs, 'armLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / blockCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const block = cell * 0.86;
    const span = cell * armLength;
    const thick = span * 0.55;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillStyle = color;
        ctx.fillRect(cx - block * 0.5, cy - block * 0.5, block, block);
        // Knockout the cross in the background color.
        ctx.fillStyle = bg;
        ctx.fillRect(cx - thick * 0.5, cy - span, thick, span * 2);
        ctx.fillRect(cx - span, cy - thick * 0.5, span * 2, thick);
      }
    }
  },
};
