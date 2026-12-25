import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'count',
    label: 'Streak Count',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'travelCycles',
    label: 'Travel Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * shooting-stars — diagonal streaks, each a tapered comet tail capped by a small
 * star head, that fly across the canvas on parallel lanes and wrap around. The
 * lanes and per-streak offsets are structural; the diagonal travel is
 * time-driven, so meteors keep streaking endlessly along the same trajectory.
 *
 * Motion: each streak advances along its diagonal by a whole wrap-length over
 * the loop (toroidal), so t=0 ≡ t=4s (seamless meteor shower).
 */
// scheme-mode: indexed — each streak takes a foreground color
export const shootingStars: PatternGenerator = {
  name: 'shooting-stars',
  displayName: 'Shooting Stars',
  description: 'Diagonal comet streaks with tapered tails and small star heads flying across parallel lanes and wrapping at the edges, like an endless meteor shower',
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

    const { width, height, rand } = options;
    const count = Math.round(getParam(options, paramDefs, 'count'));
    const cycles = Math.round(getParam(options, paramDefs, 'travelCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCount = Math.max(4, Math.round(count * granularity));
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    const progress = (phase / (Math.PI * 2)) % 1;

    // Travel direction (down-right diagonal); meteors slide along this axis and
    // wrap on a torus so the field is always populated.
    const dirLen = Math.hypot(1.4, 1);
    const dx = 1.4 / dirLen;
    const dy = 1 / dirLen;
    const span = (width + height) * 1.4;
    const tailLen = Math.max(8, (Math.min(width, height) * 0.45) / granularity);
    const headR = Math.max(2, Math.min(width, height) * 0.05);

    for (let i = 0; i < effCount; i++) {
      // Structural per-streak band offset + start fixed by rand.
      const bandX = rand() * width;
      const bandY = rand() * height;
      const start = rand();
      const colorIdx = Math.floor(rand() * palette.length);

      // Advance along the diagonal, wrapped over the toroidal canvas.
      const along = ((start + progress) % 1) * span;
      const hx = ((bandX + dx * along) % width + width) % width;
      const hy = ((bandY + dy * along) % height + height) % height;
      const tx = hx - dx * tailLen;
      const ty = hy - dy * tailLen;

      ctx.strokeStyle = palette[colorIdx];
      ctx.lineWidth = headR * 0.7;
      ctx.lineCap = 'round';
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      ctx.globalAlpha = 1;
      ctx.fillStyle = palette[colorIdx];
      ctx.beginPath();
      for (let p = 0; p < 8; p++) {
        const r = p % 2 === 0 ? headR : headR * 0.4;
        const a = (p / 8) * Math.PI * 2 - Math.PI / 2;
        const sx = hx + Math.cos(a) * r;
        const sy = hy + Math.sin(a) * r;
        if (p === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  },
};
