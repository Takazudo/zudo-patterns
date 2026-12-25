import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'freqA',
    label: 'Frequency A',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'freqB',
    label: 'Frequency B',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'stack',
    label: 'Stacked Curves',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * lissajous-phase-drift — a stack of Lissajous figures whose phase offset δ
 * drifts continuously, sweeping each figure through its full ellipse↔figure-8
 * morph cycle so the whole bundle appears to fold and unfold.
 *
 * Motion: δ is loopPhase, advancing exactly one full 2π over the 4s loop, so the
 * curve shape at t=0 matches the shape at t=4s — seamless morph.
 */
// scheme-mode: indexed — each stacked curve takes the next fgColor
export const lissajousPhaseDrift: PatternGenerator = {
  name: 'lissajous-phase-drift',
  displayName: 'Lissajous Phase Drift',
  description: 'Stacked Lissajous figures whose phase offset drifts so each curve folds endlessly between an open ellipse and a pinched figure-eight',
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
    const freqA = Math.round(getParam(options, paramDefs, 'freqA'));
    const freqB = Math.round(getParam(options, paramDefs, 'freqB'));
    const stack = Math.round(getParam(options, paramDefs, 'stack'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const ax = minDim * 0.44;
    const ay = minDim * 0.44;

    // Granularity sets the per-curve sampling density.
    const samples = Math.max(220, Math.floor(660 * granularity));

    const delta = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    ctx.lineWidth = Math.max(1, minDim * 0.011);
    ctx.lineJoin = 'round';

    for (let s = 0; s < stack + 4; s++) {
      if (s >= stack) break;
      // Each stacked curve gets a small static phase lead so they don't overlap.
      const lead = (s / stack) * Math.PI * 0.6;
      const shrink = 1 - s * (0.12 / Math.max(1, stack));
      ctx.strokeStyle = palette[s % palette.length];
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const t = (i / samples) * Math.PI * 2;
        const x = cx + ax * shrink * Math.sin(freqA * t + delta + lead);
        const y = cy + ay * shrink * Math.sin(freqB * t);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
