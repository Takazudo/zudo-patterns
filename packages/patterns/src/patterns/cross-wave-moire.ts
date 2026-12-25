import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'frequency',
    label: 'Wave Frequency',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'crossAngle',
    label: 'Cross Spread',
    min: 0.15,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
];

/**
 * cross-wave-moire — two diagonal swell wave-fields crossing at an angle whose
 * interference produces a shifting moiré of bright lobes, the classic cross-sea
 * texture where swell trains from two directions overlap and beat against
 * each other.
 *
 * Motion: each wave-field's phase drifts in opposite directions by `phase`,
 * running integer drift cycles over the 4s loop, so the interference pattern
 * repeats at t=4s (seamless). Sampled on a granularity-scaled grid; rand picks
 * the two swell colours.
 */
// scheme-mode: semantic — bg base, interference crests from two fg picks
export const crossWaveMoire: PatternGenerator = {
  name: 'cross-wave-moire',
  displayName: 'Cross Wave Moire',
  description: 'Two diagonal swell wave-fields crossing at an angle whose interference produces a shifting moire of bright lobes, like a cross-sea',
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
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const frequency = Math.round(getParam(options, paramDefs, 'frequency'));
    const crossAngle = getParam(options, paramDefs, 'crossAngle');
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cA = palette[0];
    const cB = palette[palette.length > 1 ? 1 : 0];

    // Granularity sets the sampling cell — coarser at low granularity.
    const cellPx = Math.max(2, Math.round(4 / granularity));
    const cols = Math.ceil(width / cellPx);
    const rows = Math.ceil(height / cellPx);
    const minDim = Math.min(width, height);

    // Two swell directions splayed about horizontal by crossAngle.
    const a1 = crossAngle;
    const a2 = -crossAngle;
    const dir1x = Math.cos(a1);
    const dir1y = Math.sin(a1);
    const dir2x = Math.cos(a2);
    const dir2y = Math.sin(a2);
    const k = (frequency * Math.PI * 2) / minDim;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cellPx;
        const y = r * cellPx;
        const w1 = Math.sin((x * dir1x + y * dir1y) * k + phase);
        const w2 = Math.sin((x * dir2x + y * dir2y) * k - phase);
        const v = (w1 + w2) * 0.5;
        if (v <= 0.2) continue;
        // Brighter overlap lobes fill with the second colour.
        ctx.fillStyle = v > 0.7 ? cB : cA;
        ctx.fillRect(x, y, cellPx, cellPx);
      }
    }
  },
};
