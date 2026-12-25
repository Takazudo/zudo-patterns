import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'comets',
    label: 'Comet Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'tailLength',
    label: 'Tail Length',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.26,
  },
  granularityParam(),
];

/**
 * comet-streak-tails — a field of comets racing diagonally across the sky, each
 * a bright head trailing a fading gradient tail. Each comet travels its full
 * diagonal track over the loop and wraps, with per-comet phase offsets so they
 * stagger. Head/tail positions are pure functions of loopPhase (seamless).
 */
// scheme-mode: indexed — each comet a distinct fgColor
export const cometStreakTails: PatternGenerator = {
  name: 'comet-streak-tails',
  displayName: 'Comet Streak Tails',
  description: 'A field of comets racing diagonally across the night sky, each a bright head trailing a long fading tail',
  paramDefs,

  animatable: {
    defaultDurationMs: 6000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const comets = Math.round(getParam(options, paramDefs, 'comets'));
    const tailLength = getParam(options, paramDefs, 'tailLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 6, 1) / (Math.PI * 2); // 0..1
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const diag = Math.hypot(width, height);
    const dirX = width / diag;
    const dirY = height / diag;
    const headR = Math.max(1.5, (diag * 0.01) / granularity);

    ctx.lineCap = 'round';
    for (let i = 0; i < comets; i++) {
      // Per-comet lateral offset and phase stagger.
      const lateral = rand();
      const offset = rand();
      const col = palette[i % palette.length];

      const prog = (phase + offset) % 1;
      // Travel along the diagonal direction; perpendicular offset spreads them.
      // Spread is kept within ±0.25·diag (was ±0.6·diag): a wider band could push
      // every comet off the perpendicular axis of the canvas, so a low comet count
      // (seed-randomized, min 4) at a given frame left the whole sky blank.
      const perpX = -dirY * (lateral - 0.5) * diag * 0.5;
      const perpY = dirX * (lateral - 0.5) * diag * 0.5;
      const startX = -diag * 0.2 + perpX;
      const startY = -diag * 0.2 + perpY;
      const travel = diag * 1.4;
      const hx = startX + dirX * travel * prog;
      const hy = startY + dirY * travel * prog;
      const tlen = diag * tailLength;
      const tx = hx - dirX * tlen;
      const ty = hy - dirY * tlen;

      const grad = ctx.createLinearGradient(tx, ty, hx, hy);
      grad.addColorStop(0, withAlpha(col, 0));
      grad.addColorStop(1, withAlpha(lighten(col, 0.4), 0.85));
      ctx.strokeStyle = grad;
      ctx.lineWidth = headR * 1.6;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      // Bright head.
      ctx.fillStyle = withAlpha(lighten(col, 0.55), 0.95);
      ctx.beginPath();
      ctx.arc(hx, hy, headR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
