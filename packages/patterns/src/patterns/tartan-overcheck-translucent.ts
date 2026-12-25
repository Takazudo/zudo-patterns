import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'sett',
    label: 'Sett Bands',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'bandAlpha',
    label: 'Band Opacity',
    min: 0.25,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'thinRatio',
    label: 'Thin Stripe Ratio',
    min: 0.1,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.25,
  },
];

/**
 * Tartan Overcheck (Translucent) — a tartan sett rendered as overlapping
 * translucent warp and weft bands. Each band is drawn at partial opacity, so
 * where vertical and horizontal bands cross the colors visually multiply into
 * deeper crossings — the hallmark of woven tartan cloth. Alternating wide and
 * thin stripes within the sett give the irregular overcheck rhythm.
 */
// scheme-mode: semantic — bg + translucent warp/weft bands from fg pool
export const tartanOvercheckTranslucent: PatternGenerator = {
  name: 'tartan-overcheck-translucent',
  displayName: 'Tartan Overcheck (Translucent)',
  description:
    'Tartan sett of overlapping translucent warp and weft bands; crossings multiply into deeper hues like woven cloth, with alternating wide and thin overcheck stripes.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const sett = Math.max(3, Math.round(getParam(options, paramDefs, 'sett')));
    const bandAlpha = getParam(options, paramDefs, 'bandAlpha');
    const thinRatio = getParam(options, paramDefs, 'thinRatio');

    // Base sett cell size; granularity scales the repeat (tiling: divide).
    const baseCell = Math.max(width, height) / sett / granularity;

    // Build the sett rhythm: alternating wide/thin stripes with cycled colors.
    // Consume rand() unconditionally for each stripe to keep PRNG stable.
    const stripeWidths: number[] = [];
    const stripeColors: string[] = [];
    const repeatCount = sett;
    for (let i = 0; i < repeatCount; i++) {
      const r = rand();
      const isThin = i % 2 === 1;
      const w = baseCell * (isThin ? thinRatio : 1);
      stripeWidths.push(w);
      stripeColors.push(fgColors[(i + Math.floor(r * fgColors.length)) % fgColors.length]);
    }
    const settLength = stripeWidths.reduce((a, b) => a + b, 0) || baseCell;

    // Center-anchor the repeating sett phase (granularity root point).
    const { ox, oy } = centeredGridOrigin(width, height, settLength);

    // Map a canvas coordinate to a stripe index within one sett repeat.
    const stripeAt = (coord: number): number => {
      let local = ((coord % settLength) + settLength) % settLength;
      for (let i = 0; i < stripeWidths.length; i++) {
        local -= stripeWidths[i];
        if (local < 0) return i;
      }
      return stripeWidths.length - 1;
    };

    // Vertical warp bands across the full canvas width, drawn translucent.
    let x = ox - settLength;
    while (x < width + settLength) {
      let idx = 0;
      let cursor = x;
      while (cursor < x + settLength && cursor < width + settLength) {
        const w = stripeWidths[idx % stripeWidths.length];
        const drawX = cursor;
        if (drawX + w > 0 && drawX < width) {
          ctx.fillStyle = withAlpha(stripeColors[idx % stripeColors.length], bandAlpha);
          ctx.fillRect(drawX, 0, w + 0.5, height);
        }
        cursor += w;
        idx++;
      }
      x += settLength;
    }

    // Horizontal weft bands overlaid translucent — crossings deepen in color.
    let y = oy - settLength;
    while (y < height + settLength) {
      let idx = 0;
      let cursor = y;
      while (cursor < y + settLength && cursor < height + settLength) {
        const h = stripeWidths[idx % stripeWidths.length];
        const drawY = cursor;
        // Offset the weft color cycle by the warp index at this row so the
        // overcheck grid reads as a genuine two-axis sett, not a mirror.
        const colorIdx = (idx + stripeAt(cursor)) % stripeColors.length;
        if (drawY + h > 0 && drawY < height) {
          ctx.fillStyle = withAlpha(stripeColors[colorIdx], bandAlpha);
          ctx.fillRect(0, drawY, width, h + 0.5);
        }
        cursor += h;
        idx++;
      }
      y += settLength;
    }
  },
};
