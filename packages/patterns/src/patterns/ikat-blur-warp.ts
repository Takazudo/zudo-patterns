import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  {
    // Strength of the warp-thread "bleed" — the feathered horizontal jitter that
    // gives ikat its blurry, resist-dyed edges.
    type: 'slider',
    key: 'feather',
    label: 'Feather',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  {
    // Vertical resolution of the warp jitter (rows of bleed segments per band).
    type: 'slider',
    key: 'bleedRows',
    label: 'Bleed Rows',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  granularityParam(),
];

/**
 * Ikat — the resist-dye weave whose pattern edges blur because the warp threads
 * are dyed before weaving and never line up perfectly. Vertical color bands are
 * broken into stacked segments, each horizontally jittered (feathered) so the
 * boundaries shimmer with the signature ikat "flame" bleed.
 */
// scheme-mode: semantic — bg + feathered vertical ikat warp bands from fg pool
export const ikatBlurWarp: PatternGenerator = {
  name: 'ikat-blur-warp',
  displayName: 'Ikat Blur Warp',
  description: 'Resist-dyed vertical ikat bands with feathered, blurry warp edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bandCount')));
    const feather = getParam(options, paramDefs, 'feather');
    const bleedRows = Math.max(2, Math.round(getParam(options, paramDefs, 'bleedRows')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const bandW = (width / bandCount) / granularity;
    const rowH = height / bleedRows;
    const jitterMax = bandW * feather;

    const cols = Math.ceil(width / bandW) + 4;
    const { ox } = centeredGridOrigin(width, height, bandW);

    for (let c = -2; c < cols; c++) {
      const baseX = c * bandW + ox;
      if (baseX < -bandW || baseX > width + bandW) continue;

      // Color for this warp band — vary per band index.
      const color = fgColors[((c % fgColors.length) + fgColors.length) % fgColors.length];

      // Stack feathered segments down the band; each shifts left/right by jitter.
      for (let r = -1; r <= bleedRows; r++) {
        const y = r * rowH;
        // Unconditional rand() draw keeps the PRNG stable regardless of feather.
        const j = (rand() * 2 - 1) * jitterMax;
        ctx.fillStyle = color;
        // Slight overdraw (rowH+1, bandW + a sliver) hides seams between segments.
        ctx.fillRect(baseX + j, y, bandW + 1, rowH + 1);
      }
    }
  },
};
