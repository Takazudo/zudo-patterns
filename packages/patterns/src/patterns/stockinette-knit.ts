import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Stockinette Knit — neat columns of V-shaped knit loops.
 * Each V loop is drawn as two arcs meeting at a center point, offset per row.
 */
// scheme-mode: minimal-2
export const stockinetteKnit: PatternGenerator = {
  name: 'stockinette-knit',
  displayName: 'Stockinette Knit',
  description: 'The smooth knit face of stocking stitch, neat columns of interlocking V-shaped loops nesting row on row like the front of a hand-knitted sweater.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');

    // Stitch cell dimensions — wider than tall (typical knit stitch proportion)
    const stitchW = Math.max(4, Math.round((width / 20) / granularity));
    const stitchH = Math.max(3, Math.round(stitchW * 0.75));

    const fg = fgColors[0];
    const fgDark = darken(fg, 0.85);
    const fgLight = lighten(fg, 0.15);

    ctx.lineWidth = Math.max(1, stitchW * 0.2);
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / stitchW) + 4;
    const rows = Math.ceil(height / stitchH) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * stitchW;
        const y = row * stitchH;

        if (x > width + stitchW || y > height + stitchH) continue;

        // V-shape: two legs meeting at center bottom
        const cx = x + stitchW / 2;
        const top = y;
        const bottom = y + stitchH;
        const leftX = x + stitchW * 0.1;
        const rightX = x + stitchW * 0.9;

        // Left leg of V (highlight side)
        ctx.strokeStyle = fgLight;
        ctx.beginPath();
        ctx.moveTo(leftX, top);
        ctx.quadraticCurveTo(x + stitchW * 0.3, bottom * 0.5 + top * 0.5, cx, bottom - stitchH * 0.1);
        ctx.stroke();

        // Right leg of V (shadow side)
        ctx.strokeStyle = fgDark;
        ctx.beginPath();
        ctx.moveTo(rightX, top);
        ctx.quadraticCurveTo(x + stitchW * 0.7, bottom * 0.5 + top * 0.5, cx, bottom - stitchH * 0.1);
        ctx.stroke();
      }
    }
  },
};
