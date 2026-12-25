import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Swell Bands',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Swell Height',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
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
  granularityParam(),
];

/**
 * rolling-swell-drift — broad horizontal swell bands of solid colour whose
 * crest line travels sideways across the canvas, like a long-period ocean
 * ground-swell rolling past a fixed viewpoint.
 *
 * Motion: the sinusoidal crest is offset by `phase` (integer drift cycles over
 * the 4s loop) so the whole swell scrolls left-to-right and lands back on its
 * starting offset at t=4s. rand only picks each band's structural colour.
 */
// scheme-mode: indexed — successive swell bands cycle through fgColors
export const rollingSwellDrift: PatternGenerator = {
  name: 'rolling-swell-drift',
  displayName: 'Rolling Swell Drift',
  description: 'Broad horizontal ocean-swell bands whose crest line travels sideways across the canvas like a long-period ground swell',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity sharpens the crest by sampling more vertical columns.
    const cols = Math.max(48, Math.floor(160 * granularity));
    const step = width / cols;
    const bandHeight = height / bands;
    const amp = amplitude * height;

    // Structural per-band colour pick (fixed-count → byte-stable).
    const bandColors: string[] = [];
    for (let b = 0; b < bands + 4; b++) {
      bandColors.push(palette[b % palette.length]);
    }

    for (let b = bands + 3; b >= 0; b--) {
      ctx.fillStyle = bandColors[b];
      ctx.beginPath();
      ctx.moveTo(0, height + amp);
      for (let c = 0; c <= cols; c++) {
        const x = c * step;
        const u = (x / width) * Math.PI * 2;
        const crest = b * bandHeight + Math.sin(u - phase + b * 0.6) * amp;
        ctx.lineTo(x, crest);
      }
      ctx.lineTo(width, height + amp);
      ctx.closePath();
      ctx.fill();
    }
  },
};
