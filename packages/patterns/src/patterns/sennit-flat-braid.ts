import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columnWidth',
    label: 'Column Width',
    min: 24,
    max: 120,
    step: 2,
    defaultValue: 56,
  },
  {
    type: 'slider',
    key: 'stitchHeight',
    label: 'Stitch Height',
    min: 12,
    max: 60,
    step: 2,
    defaultValue: 26,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
];

/**
 * Sennit flat braid — vertical flat sennit braids (the flat plaited cord),
 * each column a stack of interlocking chevron stitches that cross over-under.
 * Crossing stitches are redrawn on top to fake the woven over strand.
 */
// scheme-mode: semantic — bg + cord colors from fg pool
export const sennitFlatBraid: PatternGenerator = {
  name: 'sennit-flat-braid',
  displayName: 'Sennit Braid',
  description: 'Vertical flat sennit braids of interlocking chevron stitches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columnWidth = getParam(options, paramDefs, 'columnWidth') / granularity;
    const stitchHeight = getParam(options, paramDefs, 'stitchHeight') / granularity;
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cols = Math.ceil(width / columnWidth) + 4;
    const rows = Math.ceil(height / stitchHeight) + 4;
    const hw = columnWidth * 0.36;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let col = -2; col < cols; col++) {
      const cx = col * columnWidth + columnWidth / 2;
      const colorBase = Math.floor(rand() * fgColors.length);
      if (cx < -columnWidth || cx > width + columnWidth) continue;

      for (let row = -2; row < rows; row++) {
        const cy = row * stitchHeight;
        const odd = ((row % 2) + 2) % 2;

        // Left-leaning then right-leaning diagonal cords (the flat braid Vs).
        ctx.strokeStyle = fgColors[colorBase % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cx - hw, cy);
        ctx.lineTo(cx + hw, cy + stitchHeight);
        ctx.stroke();

        ctx.strokeStyle = fgColors[(colorBase + 1) % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cx + hw, cy);
        ctx.lineTo(cx - hw, cy + stitchHeight);
        ctx.stroke();

        // Redraw the over cord's central segment on top to fake the weave.
        const overColor = odd === 0
          ? fgColors[colorBase % fgColors.length]
          : fgColors[(colorBase + 1) % fgColors.length];
        ctx.strokeStyle = overColor;
        ctx.beginPath();
        if (odd === 0) {
          ctx.moveTo(cx - hw * 0.4, cy + stitchHeight * 0.4);
          ctx.lineTo(cx + hw * 0.4, cy + stitchHeight * 0.6);
        } else {
          ctx.moveTo(cx + hw * 0.4, cy + stitchHeight * 0.4);
          ctx.lineTo(cx - hw * 0.4, cy + stitchHeight * 0.6);
        }
        ctx.stroke();
      }
    }
  },
};
