import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cusps',
    label: 'Cusps',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'breathDepth',
    label: 'Breath Depth',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/**
 * epicycloid-breathe — an epicycloid (rolling-circle) bloom whose rolling-radius
 * ratio pulses, so the cusped flower swells and contracts as if breathing while
 * its lobes sharpen and round.
 *
 * Motion: the ratio modulation is a cosine of loopPhase over the 4s loop, so the
 * shape at t=0 equals the shape at t=4s — a seamless inhale/exhale.
 */
// scheme-mode: indexed — concentric breathing rings step through fgColors
export const epicycloidBreathe: PatternGenerator = {
  name: 'epicycloid-breathe',
  displayName: 'Epicycloid Breathe',
  description: 'A cusped epicycloid bloom that inhales and exhales as its rolling-circle ratio pulses, lobes sharpening and rounding with each breath',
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
    const cusps = Math.round(getParam(options, paramDefs, 'cusps'));
    const breathDepth = getParam(options, paramDefs, 'breathDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);

    // Granularity sets the angular sampling of each epicycloid outline.
    const samples = Math.max(200, Math.floor(640 * granularity));

    const phase = loopPhase(options.timeSec, 4, 1);
    // Breathing factor in [1-depth, 1+depth], cos so t=0 and t=4s coincide.
    const breath = 1 + breathDepth * Math.cos(phase);

    const rings = 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];
    ctx.lineWidth = Math.max(1, minDim * 0.012);
    ctx.lineJoin = 'round';

    for (let ring = 0; ring < rings + 4; ring++) {
      if (ring >= rings) break;
      const baseR = minDim * 0.12 * (ring + 1.4);
      const Rsmall = (baseR / cusps) * breath;
      const Rbig = baseR;
      ctx.strokeStyle = palette[ring % palette.length];
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const t = (i / samples) * Math.PI * 2;
        const k = Rbig / Rsmall;
        const x = cx + Rsmall * ((k + 1) * Math.cos(t) - Math.cos((k + 1) * t));
        const y = cy + Rsmall * ((k + 1) * Math.sin(t) - Math.sin((k + 1) * t));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
