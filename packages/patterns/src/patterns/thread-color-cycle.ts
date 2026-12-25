import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cycleSpan',
    label: 'Color Span',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'cycles',
    label: 'Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * thread-color-cycle — vertical warp threads, each rendered as a tall stripe,
 * whose colour migrates continuously up along its own length: every thread is a
 * travelling gradient through the palette ring, so the whole curtain looks like
 * dyed yarn whose hue is being drawn up through the fabric.
 *
 * Motion: the per-pixel colour coordinate is its vertical position plus a phase
 * that advances an integer number of full palette cycles over the 4s loop, so
 * the colour field is identical at t=0 and t=4s (seamless). The thread layout is
 * fixed; rand only shuffles the palette. The colour scroll is time-driven only.
 */
// scheme-mode: indexed — every thread interpolates continuously through the fgColors ring along its height
export const threadColorCycle: PatternGenerator = {
  name: 'thread-color-cycle',
  displayName: 'Thread Color Cycle',
  description: 'Vertical warp threads whose colour is drawn continuously up their own length, each stripe a travelling gradient through the palette like freshly dyed yarn',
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
    const cycleSpan = Math.round(getParam(options, paramDefs, 'cycleSpan'));
    const cycles = Math.round(getParam(options, paramDefs, 'cycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ringLen = palette.length;

    // Granularity scales the number of warp threads.
    const threads = Math.max(4, Math.round(14 * granularity));
    const tw = width / threads;
    const bands = Math.max(8, Math.round(18 * granularity));
    const bh = height / bands;

    const phase = loopPhase(options.timeSec, 4, cycles);
    const scroll = (phase / (2 * Math.PI)) * ringLen;

    for (let t = 0; t < threads + 4; t++) {
      // Each thread starts at a different point in the ring for a striped look.
      const threadOffset = t * 0.5;
      for (let band = 0; band < bands + 4; band++) {
        // Colour coordinate climbs with vertical band, scrolling over time.
        const u = band * (cycleSpan / bands) * ringLen + scroll + threadOffset;
        const lo = ((Math.floor(u) % ringLen) + ringLen) % ringLen;
        const frac = u - Math.floor(u);
        ctx.fillStyle = lerpColor(palette[lo], palette[(lo + 1) % ringLen], frac);
        ctx.fillRect(t * tw, band * bh, tw + 0.5, bh + 0.5);
      }
    }
  },
};
