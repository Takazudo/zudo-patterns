import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of large buffalo blocks across the canvas at granularity 1.
  { type: 'slider', key: 'blockCount', label: 'Block Count', min: 4, max: 14, step: 1, defaultValue: 8 },
  // Opacity of the overlaid bands forming the mid-tone blend cells.
  { type: 'slider', key: 'blend', label: 'Band Blend', min: 0.4, max: 0.85, step: 0.05, defaultValue: 0.6 },
  // Granularity scales the block size (tiling).
  granularityParam({ label: 'Block Size' }),
];

/**
 * Buffalo Check Block — the bold lumberjack buffalo plaid: wide bands of one
 * color crossing horizontally and vertically over the bg, the overlaps forming
 * the dark accent squares and the singles forming the mid-tone.
 */
// scheme-mode: minimal-2 — one fg band color layered in two directions
export const buffaloCheckBlock: PatternGenerator = {
  name: 'buffalo-check-block',
  displayName: 'Buffalo Check Block',
  description: 'Bold lumberjack buffalo plaid of wide crossing bands with dark overlap squares',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const blockCount = Math.round(getParam(options, paramDefs, 'blockCount'));
    const blend = getParam(options, paramDefs, 'blend');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Seeded band color (consume rand() unconditionally).
    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / blockCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = withAlpha(color, blend);
    for (let col = -2; col < cols; col++) {
      if (((col % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(col * cell + ox, 0, cell, height);
    }
    for (let row = -2; row < rows; row++) {
      if (((row % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(0, row * cell + oy, width, cell);
    }
  },
};
