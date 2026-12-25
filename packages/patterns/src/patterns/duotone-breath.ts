import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tilt',
    label: 'Gradient Tilt',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'depth',
    label: 'Crossfade Depth',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * duotone-breath — a calm full-bleed two-color tint (a soft vertical gradient
 * between two fg colors) that slowly breathes by crossfading the whole field
 * back and forth between the two tones.
 *
 * Motion: the crossfade mix is a cos(phase) over one cycle per 4s loop, so the
 * field returns to its exact t=0 tint at t=4s.
 */
// scheme-mode: indexed — two fg colors crossfading across a tilted gradient
export const duotoneBreath: PatternGenerator = {
  name: 'duotone-breath',
  displayName: 'Duotone Breath',
  description: 'A calm two-color tint slowly breathes by crossfading the whole field back and forth between two tones',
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
    const tilt = getParam(options, paramDefs, 'tilt');
    const depth = getParam(options, paramDefs, 'depth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colA = palette[colorOffset % palette.length];
    const colB = palette[(colorOffset + 1) % palette.length];

    const phase = loopPhase(options.timeSec, 4, 1);
    // Whole-field crossfade between the two tones: 0..1 and back over the loop.
    const mix = 0.5 + 0.5 * Math.cos(phase) * depth;

    // Endpoints of the gradient swap weighting as the field breathes.
    const start = lerpColor(colA, colB, mix);
    const end = lerpColor(colB, colA, mix * tilt);

    // Granularity tilts the gradient axis from vertical toward diagonal.
    const ax = width * tilt * Math.min(1, granularity);
    const grad = ctx.createLinearGradient(0, 0, ax, height);
    grad.addColorStop(0, start);
    grad.addColorStop(0.5, lerpColor(start, end, 0.5));
    grad.addColorStop(1, end);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  },
};
