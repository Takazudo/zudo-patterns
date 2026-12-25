import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'stripeAlpha',
    label: 'Stripe Alpha',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'slideCycles',
    label: 'Slide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

// Repeating sett (the tartan thread plan): which fg color each stripe slot uses.
// A fixed structural sequence — not seed-shuffled per stripe — so the plaid reads
// as a coherent woven sett rather than noise.
const SETT = [0, 1, 0, 2, 3, 2, 0, 1];

/**
 * tartan-slide — a translucent overlapping-stripe tartan whose entire warp+weft
 * scrolls diagonally: the horizontal threads slide right and the vertical threads
 * slide down by exactly one full sett period over the loop, so the plaid appears
 * to travel like cloth pulled across a frame while keeping its woven cross-hatch
 * intact. Distinct from the static tartan (the sett is rigidly scrolling) and
 * from check-shift-slide (multi-color translucent THREADS with overlap blending,
 * not opaque 2-color squares).
 */
// scheme-mode: semantic — bg + multiple translucent thread colors from fg pool
export const tartanSlide: PatternGenerator = {
  name: 'tartan-slide',
  displayName: 'Tartan Slide',
  description: 'A translucent multi-color tartan whose warp and weft threads scroll diagonally by one full sett per loop, like plaid cloth pulled across a frame',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth') / granularity;
    const stripeAlpha = getParam(options, paramDefs, 'stripeAlpha');
    const slideCycles = Math.round(getParam(options, paramDefs, 'slideCycles'));

    const settLen = SETT.length;
    const period = stripeWidth * settLen;
    const phase = loopPhase(options.timeSec, 4, slideCycles);
    const travel = (phase / (Math.PI * 2)) * period;

    const cols = Math.ceil(width / stripeWidth) + settLen + 4;
    const rows = Math.ceil(height / stripeWidth) + settLen + 4;

    // Vertical threads (warp) slide horizontally.
    for (let col = -settLen; col < cols; col++) {
      const color = fgColors[SETT[((col % settLen) + settLen) % settLen] % fgColors.length];
      ctx.fillStyle = withAlpha(color, stripeAlpha);
      ctx.fillRect(col * stripeWidth + travel - period, 0, stripeWidth, height);
    }

    // Horizontal threads (weft) slide vertically — overlap blends to woven look.
    for (let row = -settLen; row < rows; row++) {
      const color = fgColors[SETT[((row % settLen) + settLen) % settLen] % fgColors.length];
      ctx.fillStyle = withAlpha(color, stripeAlpha);
      ctx.fillRect(0, row * stripeWidth + travel - period, width, stripeWidth);
    }
  },
};
