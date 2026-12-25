import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeUnit',
    label: 'Stripe Bands',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  {
    // Madras uses bright multi-color bands of irregular width.
    key: 'bandAlpha',
    label: 'Band Opacity',
    type: 'slider',
    min: 0.3,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Madras color block — bright, irregular multi-color plaid. Warp and weft each
 * lay an uneven sequence of translucent color bands; overlaps blend into the
 * busy, vivid madras checkerwork.
 */
// scheme-mode: indexed — irregular multi-color bands cycle the palette
export const madrasColorBlock: PatternGenerator = {
  name: 'madras-color-block',
  displayName: 'Madras Color Block',
  description: 'Bright irregular multi-color plaid bands woven into madras blocks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const stripeUnit = getParam(options, paramDefs, 'stripeUnit');
    const bandAlpha = getParam(options, paramDefs, 'bandAlpha');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = (Math.max(width, height) / stripeUnit) / granularity;

    // Pre-roll an irregular band sequence (color + 1..3 unit width).
    const bandCount = Math.max(8, Math.ceil((Math.max(width, height) / unit) + 4));
    const bands: { color: string; w: number }[] = [];
    for (let i = 0; i < bandCount; i++) {
      const colorIdx = Math.floor(rand() * fgColors.length);
      const w = (1 + Math.floor(rand() * 3)) * unit;
      bands.push({ color: fgColors[colorIdx % fgColors.length], w });
    }

    const drawAxis = (vertical: boolean) => {
      const span = vertical ? width : height;
      const cross = vertical ? height : width;
      let pos = -2 * unit;
      let i = 0;
      while (pos < span + 2 * unit) {
        const band = bands[i % bands.length];
        ctx.fillStyle = withAlpha(band.color, bandAlpha);
        if (vertical) ctx.fillRect(pos, -2 * unit, band.w, cross + 4 * unit);
        else ctx.fillRect(-2 * unit, pos, cross + 4 * unit, band.w);
        pos += band.w;
        i++;
      }
    };
    drawAxis(true);
    drawAxis(false);
  },
};
