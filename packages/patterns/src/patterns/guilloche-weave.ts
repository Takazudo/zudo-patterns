import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbons',
    label: 'Guilloche Ribbons',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'twists',
    label: 'Twists',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * guilloche-weave — interlacing Roman guilloche ribbons (the braided rope-band
 * of classical borders) drawn as phase-shifted sine strands whose crossing
 * points travel along the band, so the braid appears to weave and slide. The
 * travelling phase completes whole turns over the loop for a seamless plait.
 */
// scheme-mode: indexed — each braided strand draws in its own fgColor
export const guillocheWeave: PatternGenerator = {
  name: 'guilloche-weave',
  displayName: 'Guilloche Weave',
  description:
    'Interlacing Roman guilloche rope-ribbons drawn as phase-shifted strands whose braid crossings travel along the band, making the classical plait weave and slide.',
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
    const twists = Math.round(getParam(options, paramDefs, 'twists'));
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, flowCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const rowH = height / ribbons;
    const segs = Math.max(48, Math.floor(120 * granularity));
    ctx.lineCap = 'round';

    for (let b = 0; b < ribbons + 4; b++) {
      const cy = b * rowH + rowH / 2;
      if (cy - rowH > height) break;
      const amp = rowH * 0.34;
      // Two counter-running strands per ribbon form the braid.
      for (let strand = 0; strand < 2; strand++) {
        const sign = strand === 0 ? 1 : -1;
        ctx.strokeStyle = palette[(b * 2 + strand) % palette.length];
        ctx.lineWidth = Math.max(1.5, rowH * 0.12);
        ctx.beginPath();
        for (let s = 0; s <= segs; s++) {
          const u = s / segs;
          const x = u * width;
          // Travelling phase makes the crossings slide along the strand.
          const y = cy + Math.sin(u * Math.PI * 2 * twists + phase * sign) * amp * sign;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
