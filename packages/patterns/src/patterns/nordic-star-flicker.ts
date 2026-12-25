import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reps',
    label: 'Star Reps',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'points',
    label: 'Star Points',
    min: 6,
    max: 8,
    step: 2,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * nordic-star-flicker — a grid of eight-pointed Nordic / Selbu stars (the knit
 * "star of Bethlehem" motif) whose points twinkle: each star brightens and dims
 * out of phase with its neighbours, so the field shimmers like frost on wool.
 *
 * Motion: a per-star phase offset (from its grid coordinates) means stars peak at
 * different times; the global twinkle phase drives the brightness. Because the
 * per-star offset is irrational-ish across the grid, t=0 and the t=2 half-loop
 * never coincide. Integer twinkleCycles over 4s keep the twinkle loop-seamless.
 */
// scheme-mode: indexed — each star takes a fgColor; twinkle modulates its alpha
export const nordicStarFlicker: PatternGenerator = {
  name: 'nordic-star-flicker',
  displayName: 'Nordic Star Flicker',
  description: 'A grid of eight-pointed Nordic Selbu stars that twinkle out of phase with their neighbours, shimmering like frost caught on knitted wool',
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
    // Half-rate sign-flipping swell: at the t=2 half-loop this sits at its
    // opposite extreme, so even an even twinkleCycles (whose twinkle returns to
    // its t=0 value at the half-loop) still yields t=0 ≠ t=2.
    const swell = Math.sin(loopPhase(options.timeSec, 4, 1) / 2);
    const cell = Math.max(width, height) / Math.max(1, reps * granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const outerR = cell * 0.4;
    const innerR = cell * 0.17;

    ctx.lineJoin = 'round';
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        // Per-star phase offset spread across the grid so neighbours twinkle out
        // of step — guarantees the field is mid-flicker at t=0.
        const off = (c * 1.3 + r * 0.7) * 2.399963;
        const tw = (Math.sin(phase + off) + 1) / 2;
        const color = palette[((c + r) % palette.length + palette.length) % palette.length];
        ctx.fillStyle = withAlpha(color, 0.25 + tw * 0.7);
        ctx.beginPath();
        for (let p = 0; p <= points * 2; p++) {
          const a = (p * Math.PI) / points - Math.PI / 2;
          const rad = p % 2 === 0 ? outerR * (0.7 + tw * 0.4 + swell * 0.08) : innerR;
          const px = cx + Math.cos(a) * rad;
          const py = cy + Math.sin(a) * rad;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
