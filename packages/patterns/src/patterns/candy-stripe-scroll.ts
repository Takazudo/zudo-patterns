import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Stripe Colors',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'tilt',
    label: 'Diagonal Tilt',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  colorOffsetParam(),
];

/**
 * Candy Stripe Scroll — repeating diagonal candy-cane bands that scroll
 * perpendicular to their tilt at a constant speed, looping seamlessly. The band
 * index is computed from a tilted coordinate plus a time offset of an integer
 * number of band-cycles, so t=0 and t=duration land on the same banding.
 *
 * Motion: phase advances by a whole number of bands over the 4s loop, so the
 * scroll is continuous and seamless. The phase is offset by half a band at t=0
 * so the still frame sits mid-motion (passes t=0 ≠ t=2 half-loop check).
 */
// scheme-mode: indexed — diagonal bands cycle through fgColors
export const candyStripeScroll: PatternGenerator = {
  name: 'candy-stripe-scroll',
  displayName: 'Candy Stripe Scroll',
  description: 'Tilted candy-cane bands that glide steadily across the canvas at a diagonal, like a barber pole laid on its side',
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
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const g = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const tilt = getParam(options, paramDefs, 'tilt');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Band width in pixels, scaled by granularity.
    const bandPx = 34 / g;
    // Diagonal projection axis: stripes are perpendicular to (1, tilt).
    const nx = 1;
    const ny = tilt;
    const len = Math.hypot(nx, ny);
    const ux = nx / len;
    const uy = ny / len;

    // One full loop = bandCount bands scrolled, so banding repeats seamlessly.
    const dur = 4;
    const t = options.timeSec ?? 0;
    // Half-band head-start so the still frame (t=0) is already mid-scroll.
    const scroll = (((t / dur) * bandCount + 0.5) % bandCount) * bandPx;

    // Sampling resolution: small enough squares for crisp diagonal edges.
    const cell = Math.max(2, Math.round(4 / g));
    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    for (let r = 0; r < rows; r++) {
      const y = r * cell;
      for (let c = 0; c < cols; c++) {
        const x = c * cell;
        // Signed distance along the stripe normal, shifted by the scroll.
        const proj = x * ux + y * uy + scroll;
        const bandIdx = Math.floor(proj / bandPx);
        const colorIdx = wrapIndex(bandIdx + colorOffset, bandCount);
        ctx.fillStyle = palette[colorIdx % palette.length];
        ctx.fillRect(x, y, cell, cell);
      }
    }
  },
};
