import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rays',
    label: 'Sunburst Rays',
    min: 12,
    max: 32,
    step: 2,
    defaultValue: 20,
  },
  granularityParam(),
];

/**
 * shamsa-radiate — a Persian/Mughal "shamsa" (little sun) medallion: a central
 * rosette ringed by alternating long/short rays that pulse outward in a slow
 * radiant breath while a bright crest sweeps once around the wheel of rays.
 *
 * Motion: ray length breathes on `sin(phase)` and a highlight crest travels the
 * ring on `cos(phase − angle)`, both single-cycle so t=0 ≡ t=4s (seamless).
 */
// scheme-mode: indexed — ray ink from fgColors, crest lerped toward a light accent
export const shamsaRadiate: PatternGenerator = {
  name: 'shamsa-radiate',
  displayName: 'Shamsa Radiate',
  description: 'A central Persian shamsa sun-medallion whose alternating long and short rays breathe outward while a bright crest of light sweeps once around the radiant wheel',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rays = Math.round(getParam(options, paramDefs, 'rays'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cx = width / 2;
    const cy = height / 2;
    const baseR = (Math.min(width, height) / 2) * (0.9 / granularity);

    const phase = loopPhase(options.timeSec, 4, 1);
    const breath = 0.5 + 0.5 * Math.sin(phase);

    const inner = baseR * 0.28;
    const longR = baseR * (0.74 + 0.16 * breath);
    const shortR = baseR * (0.5 + 0.1 * breath);

    ctx.lineCap = 'round';
    for (let k = 0; k < rays; k++) {
      const a = (k / rays) * Math.PI * 2;
      const isLong = k % 2 === 0;
      const tip = isLong ? longR : shortR;
      // Crest of light travels once around the ring.
      const lit = 0.5 + 0.5 * Math.cos(phase - a);
      const ink = palette[k % palette.length];
      const accent = palette[(k + 1) % palette.length];
      ctx.strokeStyle = lerpColor(lerpColor(ink, bg, 0.25), accent, lit * 0.7);
      ctx.lineWidth = Math.max(1, baseR * (0.04 + 0.05 * lit));
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * tip, cy + Math.sin(a) * tip);
      ctx.stroke();
    }

    // Central rosette disk with breathing rim.
    ctx.fillStyle = lerpColor(palette[0 % palette.length], bg, 0.2);
    ctx.beginPath();
    ctx.arc(cx, cy, inner, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = lerpColor(palette[1 % palette.length], palette[2 % palette.length], breath);
    ctx.lineWidth = Math.max(1, baseR * 0.05);
    ctx.beginPath();
    ctx.arc(cx, cy, inner * (0.6 + 0.2 * breath), 0, Math.PI * 2);
    ctx.stroke();
  },
};
