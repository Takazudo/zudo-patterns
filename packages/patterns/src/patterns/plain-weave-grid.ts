import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadCount',
    label: 'Thread Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    // Gap between adjacent threads, as a fraction of the cell.
    type: 'slider',
    key: 'gapRatio',
    label: 'Thread Gap',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.12,
  },
  {
    // Shading of the under-thread relative to the over-thread (0 = none).
    type: 'slider',
    key: 'shadeDepth',
    label: 'Shade Depth',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * Plain weave — the simplest over-under weave: each warp thread alternates
 * passing over and under each weft thread in a 1×1 checker. Over-cells get the
 * full thread color, under-cells get a recessed (shaded) version.
 */
// scheme-mode: semantic — bg + warp/weft thread colors from fg pool
export const plainWeaveGrid: PatternGenerator = {
  name: 'plain-weave-grid',
  displayName: 'Plain Weave Grid',
  description: 'Classic over-under 1×1 plain weave with shaded under-threads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const threadCount = Math.max(2, Math.round(getParam(options, paramDefs, 'threadCount')));
    const gapRatio = getParam(options, paramDefs, 'gapRatio');
    const shadeDepth = getParam(options, paramDefs, 'shadeDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / threadCount / granularity;
    const gap = cell * gapRatio;
    const drawn = cell - gap;

    // Choose two thread colors (warp / weft) per seed.
    const warpColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const weftColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // 1×1 weave: warp over where (col+row) even, else weft over.
        const warpOver = (col + row) % 2 === 0;
        const baseColor = warpOver ? warpColor : weftColor;
        ctx.fillStyle = baseColor;
        ctx.fillRect(x + gap / 2, y + gap / 2, drawn, drawn);

        // Recessed under-thread sliver: a shaded inset stripe of the opposite color.
        if (shadeDepth > 0) {
          const underColor = warpOver ? weftColor : warpColor;
          ctx.globalAlpha = shadeDepth;
          ctx.fillStyle = underColor;
          if (warpOver) {
            ctx.fillRect(x + gap / 2, y + gap / 2, drawn, drawn * 0.25);
          } else {
            ctx.fillRect(x + gap / 2, y + gap / 2, drawn * 0.25, drawn);
          }
          ctx.globalAlpha = 1;
        }
      }
    }
  },
};
