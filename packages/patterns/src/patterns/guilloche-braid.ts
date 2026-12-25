import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'strands',
    label: 'Braided Strands',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'twists',
    label: 'Twists Across',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'weaveCycles',
    label: 'Weave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * guilloche-braid — interlaced sinusoidal guilloche ribbons (the engine-turned
 * banknote/Roman-frieze ornament) that weave over and under each other while the
 * whole braid travels sideways. Each strand is a phase-shifted sine; the travel
 * is an integer number of wavelengths per loop so the weave is seamless, and the
 * starting phase is mid-stroke so t=0 already shows motion.
 */
// scheme-mode: indexed — each braided strand inks with its own fgColor
export const guillocheBraid: PatternGenerator = {
  name: 'guilloche-braid',
  displayName: 'Guilloche Braid',
  description:
    'Interlaced sinusoidal guilloche ribbons weaving over and under one another while the whole engine-turned braid glides sideways, as on a Roman banded frieze.',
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
    const strands = Math.round(getParam(options, paramDefs, 'strands'));
    const twists = Math.round(getParam(options, paramDefs, 'twists'));
    const weaveCycles = Math.round(getParam(options, paramDefs, 'weaveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, weaveCycles);
    // Quarter-turn offset so the still frame already sits mid-weave.
    const travel = phase + Math.PI * 0.5;

    const bands = Math.max(1, Math.round(3 * granularity));
    const bandH = height / bands;
    const k = (twists * Math.PI * 2) / width;
    const amp = bandH * 0.34;
    ctx.lineWidth = Math.max(1.5, bandH * 0.07);
    ctx.lineCap = 'round';

    const step = 4;
    for (let b = 0; b < bands; b++) {
      const cy = b * bandH + bandH / 2;
      for (let s = 0; s < strands; s++) {
        const sp = (s / strands) * Math.PI * 2;
        ctx.strokeStyle = palette[s % palette.length];
        ctx.beginPath();
        for (let x = -step; x <= width + step; x += step) {
          const y = cy + Math.sin(k * x + sp + travel) * amp;
          if (x === -step) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
