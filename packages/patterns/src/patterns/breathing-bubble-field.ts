import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'count',
    label: 'Bubble Count',
    min: 10,
    max: 40,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    // Odd-only (1 or 3): an even cycle count makes a 2s half-loop coincide with
    // a whole sub-period, freezing the apparent motion at the loop midpoint.
    step: 2,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * breathing-bubble-field — scattered translucent bubbles fixed in place, each
 * inflating and deflating around its own resting radius on its own beat, so the
 * whole field gently breathes without any drift or rotation.
 *
 * Motion: each bubble's radius is a cosine of loopPhase offset by a per-bubble
 * structural phase, so they breathe out of sync; integer cycles loop at t=4s.
 */
// scheme-mode: indexed — each bubble samples a palette color by its index
export const breathingBubbleField: PatternGenerator = {
  name: 'breathing-bubble-field',
  displayName: 'Breathing Bubble Field',
  description: 'Scattered translucent bubbles fixed in place, each inflating and deflating around its resting size on its own beat so the field gently breathes',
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

    const { width, height, rand } = options;
    const count = Math.round(getParam(options, paramDefs, 'count'));
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, breathCycles);
    const minDim = Math.min(width, height);
    // Granularity scales the resting bubble size: bigger granularity = larger bubbles.
    const baseR = minDim * 0.06 * granularity;

    for (let i = 0; i < count; i++) {
      // rand is structural only: positions, base size, and beat offset are fixed.
      const cx = rand() * width;
      const cy = rand() * height;
      const sizeJitter = 0.6 + rand() * 0.8;
      const beat = rand() * Math.PI * 2;
      const color = palette[i % palette.length];

      const r = baseR * sizeJitter * (0.6 + 0.4 * Math.cos(phase + beat));
      if (r < 0.5) continue;
      ctx.fillStyle = withAlpha(color, 0.5);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = withAlpha(color, 0.9);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  },
};
