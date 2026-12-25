import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Nested Rings',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * rose-curve-spin — concentric rhodonea (rose) curves of the same petal count,
 * each ring scaled down and counter-rotated, with the whole bouquet turning
 * about the canvas center over the loop.
 *
 * Motion: an integer number of full rotations across the 4s loop (cycles=2), so
 * the angular offset at t=0 equals the one at t=4s — seamless spin.
 */
// scheme-mode: indexed — each nested rose ring takes the next fgColor
export const roseCurveSpin: PatternGenerator = {
  name: 'rose-curve-spin',
  displayName: 'Rose Curve Spin',
  description: 'Nested rhodonea rose curves that rotate as one bouquet around the center, inner rings counter-turning against the outer for a slow hypnotic swirl',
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
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const maxR = minDim * 0.46;

    // Granularity sets the angular sampling resolution of each rose outline.
    const samples = Math.max(180, Math.floor(540 * granularity));
    // Rhodonea petal count: odd k → k petals, even k → 2k; pick k so the count matches.
    const k = petals;

    const phase = loopPhase(options.timeSec, 4, 2);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    ctx.lineWidth = Math.max(1, minDim * 0.012);
    ctx.lineJoin = 'round';

    for (let ring = 0; ring < rings + 4; ring++) {
      if (ring >= rings) break;
      const scale = maxR * (1 - ring / (rings + 0.5));
      // Alternate rings turn the opposite way for the counter-rotation feel.
      const dir = ring % 2 === 0 ? 1 : -1;
      const offset = phase * dir * (1 + ring * 0.25);
      ctx.strokeStyle = palette[ring % palette.length];
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const a = (i / samples) * Math.PI * 2;
        const rad = scale * Math.cos(k * a);
        const x = cx + rad * Math.cos(a + offset);
        const y = cy + rad * Math.sin(a + offset);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
