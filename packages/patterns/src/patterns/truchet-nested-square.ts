import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'nestCount',
    label: 'Nested Brackets',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'strokeWidth',
    label: 'Stroke Width',
    min: 0.05,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'colorSpread',
    label: 'Color Spread',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
    advanced: true,
  },
];

/**
 * Nested Square Truchet — each tile holds a stack of concentric square corner
 * brackets, each tile randomly rotated by a quarter turn so the open corners of
 * adjacent tiles chain into a blocky right-angled maze of nested rings.
 */
// scheme-mode: semantic — bg + nested bracket strokes from fg pool
export const truchetNestedSquare: PatternGenerator = {
  name: 'truchet-nested-square',
  displayName: 'Nested Square Truchet',
  description:
    'Truchet tiles of concentric square corner-brackets, each tile quarter-turned so the open corners chain into a blocky nested-ring maze.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const nestCount = Math.max(1, Math.round(getParam(options, paramDefs, 'nestCount')));
    const strokeFrac = getParam(options, paramDefs, 'strokeWidth');
    const colorSpread = getParam(options, paramDefs, 'colorSpread');

    const tile = Math.max(width, height) / 9 / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tile + ox;
        const y = row * tile + oy;

        // Consume rand() unconditionally for PRNG stability.
        const rot = Math.floor(rand() * 4);
        const colorPick = rand();

        if (x < -tile || x > width + tile || y < -tile || y > height + tile) continue;

        ctx.save();
        ctx.translate(x + tile / 2, y + tile / 2);
        ctx.rotate((rot * Math.PI) / 2);

        ctx.lineWidth = tile * strokeFrac;

        for (let n = 0; n < nestCount; n++) {
          // Inset each successive bracket toward the tile center.
          const inset = ((n + 0.5) / nestCount) * (tile / 2);
          const baseIdx = Math.floor(colorPick * fgColors.length);
          const idx = (baseIdx + Math.round(n * colorSpread * 2)) % fgColors.length;
          ctx.strokeStyle = fgColors[idx];

          // An L-shaped corner bracket hugging the top-left corner of the tile.
          ctx.beginPath();
          ctx.moveTo(-tile / 2 + inset, tile / 2 - inset);
          ctx.lineTo(-tile / 2 + inset, -tile / 2 + inset);
          ctx.lineTo(tile / 2 - inset, -tile / 2 + inset);
          ctx.stroke();
        }

        ctx.restore();
      }
    }
  },
};
