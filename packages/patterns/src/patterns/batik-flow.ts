import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Wax Bands',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * batik-flow — wavy resist bands evoking molten batik wax flowing across cloth.
 * The horizontal undulating bands shift their wave crests sideways and breathe
 * in amplitude, so the marbled wax-resist field appears to slowly pour.
 *
 * Motion: crest offset and amplitude both come from loopPhase, advancing one
 * full wavelength per loop so the band crests realign seamlessly at t=4s.
 */
// scheme-mode: gradient — bands blend between two adjacent fgColors
export const batikFlow: PatternGenerator = {
  name: 'batik-flow',
  displayName: 'Batik Flow',
  description: 'Undulating resist bands that pour sideways and breathe in amplitude like molten batik wax flowing across stretched cloth',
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
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const bandCount = Math.max(3, Math.round(bands * granularity));
    const bandH = height / bandCount;

    const phase = loopPhase(options.timeSec, 4, flowCycles);
    const amp = bandH * (0.35 + 0.25 * (1 - Math.cos(phase)) / 2);
    const stepX = Math.max(2, width / 48);

    // +4 extra bands so scaled-up granularity always reaches the bottom edge.
    for (let b = -2; b < bandCount + 4; b++) {
      const c0 = palette[b % palette.length < 0 ? 0 : ((b % palette.length) + palette.length) % palette.length];
      const c1 = palette[(((b + 1) % palette.length) + palette.length) % palette.length];
      ctx.fillStyle = lerpColor(c0, c1, 0.5);
      ctx.beginPath();
      const yTop = (xx: number) =>
        b * bandH + Math.sin((xx / width) * Math.PI * 2 * 1.5 + phase + b * 0.4) * amp;
      ctx.moveTo(0, yTop(0));
      for (let x = stepX; x <= width; x += stepX) ctx.lineTo(x, yTop(x));
      ctx.lineTo(width, (b + 1) * bandH);
      ctx.lineTo(0, (b + 1) * bandH);
      ctx.closePath();
      ctx.fill();
    }
  },
};
