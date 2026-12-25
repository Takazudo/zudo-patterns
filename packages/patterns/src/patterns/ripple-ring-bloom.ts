import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * ripple-ring-bloom — concentric rings emanating from the canvas centre that
 * bloom outward and fade, like the spreading ripple after a drop hits still
 * water, the ring band sweeping continuously through the radius.
 *
 * Motion: a radial phase term shifts the ring crests outward over the 4s loop,
 * running integer pulse cycles so the ring positions repeat at t=4s (seamless).
 * Rings are filled annuli sampled per radial step. rand only sets ring colours.
 */
// scheme-mode: indexed — concentric rings cycle through fgColors outward
export const rippleRingBloom: PatternGenerator = {
  name: 'ripple-ring-bloom',
  displayName: 'Ripple Ring Bloom',
  description: 'Concentric rings emanating from the canvas centre that bloom outward and fade like the spreading ripple after a drop hits still water',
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
    const ringDensity = Math.round(getParam(options, paramDefs, 'ringDensity'));
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (thinner) rings into the same radius.
    const rings = Math.max(3, Math.round(ringDensity * granularity));
    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + 4;
    const ringStep = maxR / rings;
    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Outward drift in radius units derived from the loop phase.
    const drift = (phase / (Math.PI * 2)) * ringStep;

    // Outermost-first so inner rings paint over outer fills (clean annuli).
    for (let i = rings + 1; i >= 0; i--) {
      const rOuter = i * ringStep + (drift % ringStep);
      const rInner = rOuter - ringStep * ringWidth;
      if (rOuter <= 0) continue;
      ctx.fillStyle = palette[i % palette.length];
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      if (rInner > 0) {
        ctx.arc(cx, cy, rInner, 0, Math.PI * 2, true);
      }
      ctx.fill('evenodd');
    }
  },
};
