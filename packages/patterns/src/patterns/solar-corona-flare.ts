import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rays',
    label: 'Corona Rays',
    min: 16,
    max: 64,
    step: 2,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'flareAmount',
    label: 'Flare Amount',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
  },
  granularityParam(),
];

/**
 * solar-corona-flare — a blazing sun disc ringed by a corona of flickering rays
 * that flare and recede. Each ray's length is modulated by a sum of sines keyed
 * to loopPhase (integer cycles → seamless), and the disc itself throbs. Reads as
 * a star's surface seething with energy at the canvas center.
 */
// scheme-mode: indexed — disc + rays cycle through fgColors
export const solarCoronaFlare: PatternGenerator = {
  name: 'solar-corona-flare',
  displayName: 'Solar Corona Flare',
  description: 'A blazing sun disc ringed by a corona of flickering rays that flare out and recede like solar prominences',
  paramDefs,

  animatable: {
    defaultDurationMs: 5000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rays = Math.round(getParam(options, paramDefs, 'rays'));
    const flareAmount = getParam(options, paramDefs, 'flareAmount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 5, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const discR = (minDim * 0.18) / granularity;
    const maxRay = minDim * 0.5;

    // Outer corona glow.
    const glow = ctx.createRadialGradient(cx, cy, discR, cx, cy, maxRay);
    glow.addColorStop(0, withAlpha(lighten(palette[0], 0.3), 0.5));
    glow.addColorStop(1, withAlpha(palette[0], 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    ctx.lineCap = 'round';
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2;
      // Flicker length: layered sines closing over the loop.
      const flick =
        0.5 +
        0.3 * Math.sin(phase + i * 0.7) +
        0.2 * Math.sin(phase * 2 + i * 1.9);
      const len = discR + maxRay * flareAmount * (0.4 + flick);
      const col = palette[i % palette.length];
      ctx.strokeStyle = withAlpha(lighten(col, 0.3), 0.35 + 0.4 * flick);
      ctx.lineWidth = Math.max(1, minDim * 0.008);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * discR, cy + Math.sin(a) * discR);
      ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      ctx.stroke();
    }

    // Throbbing sun disc.
    const throb = discR * (1 + 0.06 * Math.sin(phase * 2));
    const disc = ctx.createRadialGradient(cx, cy, 0, cx, cy, throb);
    disc.addColorStop(0, lighten(palette[1 % palette.length], 0.55));
    disc.addColorStop(0.7, palette[0]);
    disc.addColorStop(1, lighten(palette[0], 0.2));
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(cx, cy, throb, 0, Math.PI * 2);
    ctx.fill();
  },
};
