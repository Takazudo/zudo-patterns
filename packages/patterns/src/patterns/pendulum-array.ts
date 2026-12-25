import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pendulums',
    label: 'Pendulum Count',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'swingCycles',
    label: 'Swing Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * pendulum-array — a physics-demo pendulum wave: a row of bobs on rods of
 * graduated length swing back and forth, each at a slightly higher frequency
 * than its neighbour. The classic interference of frequencies makes the bobs
 * form travelling waves, snakes and momentary alignment as they sweep.
 *
 * Motion: the base swing phase advances a whole number of cycles over the 4s
 * loop (loopPhase); the integer per-pendulum frequency offsets keep every bob
 * back at its start at t=4s, so the wave is seamless.
 */
// scheme-mode: indexed — each pendulum bob takes the next fgColor
export const pendulumArray: PatternGenerator = {
  name: 'pendulum-array',
  displayName: 'Pendulum Array',
  description: 'A pendulum-wave physics demo: a row of bobs on graduated rods swinging at neighbouring frequencies, their phase interference forming travelling waves, snakes and moments of alignment',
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
    const pendulums = Math.round(getParam(options, paramDefs, 'pendulums'));
    const swingCycles = Math.round(getParam(options, paramDefs, 'swingCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, swingCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // granularity scales bob radius and rod thickness.
    const pivotY = height * 0.12;
    const maxRod = height * 0.78;
    const bobR = Math.max(2, (Math.min(width, height) / pendulums) * 0.32 * granularity);
    const colW = width / pendulums;
    const swingAmp = Math.min(colW * 1.3, width * 0.06);

    ctx.lineWidth = Math.max(1, 1.4 * granularity);

    for (let i = 0; i < pendulums; i++) {
      const pivotX = (i + 0.5) * colW;
      // Rod length graduates down the row; longer rod = lower frequency.
      const rod = maxRod * (0.45 + 0.55 * (i / Math.max(1, pendulums - 1)));
      // Integer frequency multiplier per pendulum → seamless at loop end.
      const freq = 1 + i;
      // Fixed structural phase offset per pendulum so the bobs are not all at
      // their zero-crossing simultaneously at the loop's half-point (keeps the
      // pendulum-wave staggered and the t=0 / mid-loop frames distinct).
      const swing = Math.sin(phase * freq + i * 0.7);
      const bobX = pivotX + swing * swingAmp;
      const bobY = pivotY + rod;
      const color = palette[i % palette.length];

      // Rod
      ctx.strokeStyle = withAlpha(color, 0.45);
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(bobX, bobY);
      ctx.stroke();

      // Bob
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(bobX, bobY, bobR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
