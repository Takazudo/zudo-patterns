import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbons',
    label: 'Ribbon Count',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'thickness',
    label: 'Ribbon Thickness',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * ribbon-undulation-flow — a band of parallel horizontal ribbons whose undulating
 * waves travel along their length, so each ribbon appears to flow and ripple like
 * cloth caught in a steady current.
 *
 * Motion: each ribbon's centreline is a sine whose phase advances by `phase`
 * (travelling wave); `phase` runs integer flow cycles over the 4s loop and the
 * wave count per ribbon is an integer, so the field repeats at t=4s (seamless).
 * rand only sets ribbon colours.
 */
// scheme-mode: indexed — ribbons cycle through fgColors by stripe index
export const ribbonUndulationFlow: PatternGenerator = {
  name: 'ribbon-undulation-flow',
  displayName: 'Ribbon Undulation Flow',
  description: 'Parallel horizontal ribbons whose undulating waves travel along their length so each ribbon flows and ripples like cloth in a current',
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
    const ribbons = Math.round(getParam(options, paramDefs, 'ribbons'));
    const thickness = getParam(options, paramDefs, 'thickness');
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (thinner) ribbons into the same height.
    const count = Math.max(2, Math.round(ribbons * granularity));
    const phase = loopPhase(options.timeSec, 4, flowCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const lane = height / count;
    const halfBand = (lane * thickness) / 2;
    const amp = lane * 0.6;
    const segments = Math.max(32, Math.floor(64 * granularity));
    const waves = 2;

    for (let i = 0; i < count; i++) {
      const midY = (i + 0.5) * lane;
      ctx.fillStyle = palette[i % palette.length];
      ctx.beginPath();
      // Top edge of the ribbon, left to right.
      for (let s = 0; s <= segments; s++) {
        const x = (s / segments) * width;
        const k = (x / width) * Math.PI * 2 * waves;
        const y = midY + Math.sin(k + phase + i * 0.9) * amp - halfBand;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // Bottom edge, right to left, closing the band.
      for (let s = segments; s >= 0; s--) {
        const x = (s / segments) * width;
        const k = (x / width) * Math.PI * 2 * waves;
        const y = midY + Math.sin(k + phase + i * 0.9) * amp + halfBand;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
