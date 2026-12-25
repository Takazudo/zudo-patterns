import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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
 * twinkle-diamond-field — a scattered field of small diamond "stars" that each
 * twinkle on their own staggered phase: a diamond fades up to a bright palette
 * color and back toward the background, with neighbours peaking at different
 * moments so the field sparkles asynchronously.
 *
 * Motion: each diamond's brightness = ½ + ½·sin(phase + perCellOffset), the
 * offset fixed per cell (structural); phase loops over 4s so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each twinkling diamond lerps between bg and an fgColor
export const twinkleDiamondField: PatternGenerator = {
  name: 'twinkle-diamond-field',
  displayName: 'Twinkle Diamond Field',
  description: 'A scattered field of small diamonds that twinkle on staggered phases, each fading from the background up to a bright color and back so the field sparkles asynchronously',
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
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, twinkleCycles);
    const cols = Math.max(3, Math.round(7 * granularity));
    const rows = Math.max(3, Math.round(7 * granularity));
    const cellW = width / cols;
    const cellH = height / rows;
    const half = Math.min(cellW, cellH) * 0.4;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const cx = c * cellW + cellW / 2;
        const cy = r * cellH + cellH / 2;
        // Deterministic per-cell phase offset → asynchronous twinkle.
        const offset = ((c * 7 + r * 13) % 16) * (Math.PI / 8);
        const bright = 0.5 + 0.5 * Math.sin(phase + offset);
        const star = palette[(c + r) % palette.length];
        ctx.fillStyle = lerpColor(bg, star, bright);
        ctx.beginPath();
        ctx.moveTo(cx, cy - half);
        ctx.lineTo(cx + half, cy);
        ctx.lineTo(cx, cy + half);
        ctx.lineTo(cx - half, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
