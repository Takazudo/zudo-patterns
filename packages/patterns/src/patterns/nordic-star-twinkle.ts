import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reps',
    label: 'Star Reps',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'points',
    label: 'Star Points',
    min: 6,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * nordic-star-twinkle — a grid of eight-point Nordic / Selbu stars whose rays
 * twinkle in sequence, each ray extending and brightening as a wave of light
 * circles the star.
 *
 * Motion: a phase sweeps around each star's rays, pushing a ray's tip outward
 * and lighting it as the wave reaches it, so the star sparkles like falling
 * snow-crystal frost. Integer twinkleCycles over 4s loop seamlessly.
 */
// scheme-mode: indexed — star body and twinkle highlight take separate fgColors
export const nordicStarTwinkle: PatternGenerator = {
  name: 'nordic-star-twinkle',
  displayName: 'Nordic Star Twinkle',
  description: 'A grid of eight-point Selbu Nordic stars whose rays twinkle in sequence, each ray extending and brightening as a wave of light circles the star',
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
    const reps = Math.round(getParam(options, paramDefs, 'reps'));
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, twinkleCycles);
    const cell = Math.max(width, height) / Math.max(1, reps * granularity);
    const body = fgColors[0] ?? bg;
    const spark = fgColors[1 % fgColors.length] ?? body;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const baseR = cell * 0.18;
    const maxR = cell * 0.42;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        for (let p = 0; p < points; p++) {
          const a = (p / points) * Math.PI * 2 - Math.PI / 2;
          // Wave of light circling the star: ray p peaks when phase reaches it.
          const t = (Math.sin(phase - (p / points) * Math.PI * 2) + 1) / 2;
          const tip = baseR + (maxR - baseR) * t;
          ctx.strokeStyle = withAlpha(t > 0.6 ? spark : body, 0.5 + t * 0.5);
          ctx.lineWidth = Math.max(1, cell * 0.04 * (0.6 + t * 0.6));
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * tip, cy + Math.sin(a) * tip);
          ctx.stroke();
        }
      }
    }
  },
};
