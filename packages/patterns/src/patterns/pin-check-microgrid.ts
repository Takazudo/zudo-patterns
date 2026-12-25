import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Micro Divisions',
    min: 12,
    max: 48,
    step: 1,
    defaultValue: 28,
  },
  {
    // Pin check uses single-pixel-fine crossing threads — very tight weave.
    key: 'lineWeight',
    label: 'Pin Weight',
    type: 'slider',
    min: 0.08,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Pin check microgrid — the very smallest check, single fine threads on a tight
 * spacing producing a near-solid speckle. Translucent micro warp/weft cross so
 * the intersections read as the darker "pin" dots of the weave.
 */
// scheme-mode: minimal-2 — single pin-thread color over bg
export const pinCheckMicrogrid: PatternGenerator = {
  name: 'pin-check-microgrid',
  displayName: 'Pin Check Microgrid',
  description: 'Ultra-fine single-thread check making a tight pin-check speckle',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const pinColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const lineW = Math.max(1, cell * lineWeight);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = withAlpha(pinColor, 0.55);
    for (let col = -2; col < cols; col++) {
      ctx.fillRect(col * cell - lineW / 2, -2 * cell, lineW, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      ctx.fillRect(-2 * cell, row * cell - lineW / 2, (cols + 4) * cell, lineW);
    }
  },
};
