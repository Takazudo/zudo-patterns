import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lobes',
    label: 'Roundel Lobes',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * celtic-spin-roundel — a single circular Celtic interlace band looping around a
 * central void, the whole woven disc rotating like a turning brooch.
 *
 * Motion: the closed roundel band rotates about the canvas centre by an integer
 * number of full turns over the 4s loop (seamless); the still-frame sits at t=0.
 */
// scheme-mode: indexed — inner and outer roundel bands take two fgColors
export const celticSpinRoundel: PatternGenerator = {
  name: 'celtic-spin-roundel',
  displayName: 'Celtic Spin Roundel',
  description: 'A circular Celtic interlace band looping around a central void, the whole woven disc rotating steadily like a turning ring brooch',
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
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const rBase = Math.min(width, height) * 0.4;
    // Granularity refines how many points sample the looping band.
    const samples = Math.max(120, Math.floor(240 * granularity));

    // Two phase-shifted petal bands form the over-under interlace of the disc.
    for (let band = 0; band < 2; band++) {
      const color = palette[band % palette.length];
      const accent = palette[(band + 1) % palette.length];
      const inward = band === 0 ? 1 : 0.7;
      ctx.lineWidth = rBase * 0.16;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const t = (i / samples) * Math.PI * 2;
        // A rose-curve roundel: radius modulated by lobe count.
        const rr = rBase * inward * (0.6 + 0.4 * Math.cos(lobes * t + band * Math.PI));
        const a = t + phase;
        const px = cx + rr * Math.cos(a);
        const py = cy + rr * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = lerpColor(color, accent, 0.25);
      ctx.stroke();
    }
  },
};
