import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeUnit',
    label: 'Sett Stripes',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    // Thread translucency so warp/weft overlaps blend like dyed wool.
    key: 'threadAlpha',
    label: 'Thread Opacity',
    type: 'slider',
    min: 0.3,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  granularityParam(),
];

/**
 * Tartan sett bands — a repeating multi-width stripe "sett" mirrored on both
 * axes. The same colored translucent stripe sequence is laid as warp and weft;
 * overlapping threads blend, reproducing tartan's woven cross-hatch.
 */
// scheme-mode: indexed — sett stripes cycle the fg palette
export const tartanSettBands: PatternGenerator = {
  name: 'tartan-sett-bands',
  displayName: 'Tartan Sett Bands',
  description: 'Mirrored multi-width sett stripes woven into a tartan cross-hatch',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const stripeUnit = getParam(options, paramDefs, 'stripeUnit');
    const threadAlpha = getParam(options, paramDefs, 'threadAlpha');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = (Math.max(width, height) / stripeUnit) / granularity;

    // Build a repeating sett: alternating widths (1,2,1,3) per palette color.
    const widths = [1, 2, 1, 3];
    const offset = Math.floor(rand() * fgColors.length);
    const sett: { color: string; w: number }[] = [];
    for (let i = 0; i < fgColors.length * 2; i++) {
      sett.push({
        color: fgColors[(i + offset) % fgColors.length],
        w: widths[i % widths.length],
      });
    }
    const settSpan = sett.reduce((s, b) => s + b.w, 0) * unit;

    // Warp (vertical) then weft (horizontal) — same sequence, overlapping alpha.
    const drawAxis = (vertical: boolean) => {
      const span = vertical ? width : height;
      const cross = vertical ? height : width;
      let pos = -2 * settSpan;
      let i = 0;
      while (pos < span + settSpan) {
        const band = sett[i % sett.length];
        const w = band.w * unit;
        ctx.fillStyle = withAlpha(band.color, threadAlpha);
        if (vertical) ctx.fillRect(pos, -2 * unit, w, cross + 4 * unit);
        else ctx.fillRect(-2 * unit, pos, cross + 4 * unit, w);
        pos += w;
        i++;
      }
    };
    drawAxis(true);
    drawAxis(false);
  },
};
