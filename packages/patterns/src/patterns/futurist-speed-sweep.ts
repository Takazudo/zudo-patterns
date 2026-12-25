import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rays',
    label: 'Speed Rays',
    min: 10,
    max: 40,
    step: 1,
    defaultValue: 22,
  },
  granularityParam(),
];

/**
 * futurist-speed-sweep — an Italian-Futurist "lines of force" composition: a
 * dense fan of speed-rays radiating from an off-centre focus, sweeping around
 * the focus to convey the dynamism and velocity the Futurists prized.
 *
 * Motion: the whole ray fan rotates around the focus by phase; phase completes
 * one full revolution over the 4s loop (loopPhase, cycles=1) so the sweep is
 * seamless. Ray lengths/colours are fixed by `rand` (structural).
 */
// scheme-mode: indexed — speed rays cycle through fgColors from a focus
export const futuristSpeedSweep: PatternGenerator = {
  name: 'futurist-speed-sweep',
  displayName: 'Futurist Speed Sweep',
  description: 'A Futurist fan of speed-rays radiating from an off-center focus and sweeping around it to convey velocity and lines of force',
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
    const rand = options.rand;

    const { width, height } = options;
    const baseRays = Math.round(getParam(options, paramDefs, 'rays'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the number of rays in the fan.
    const rays = Math.max(6, Math.round(baseRays * granularity));
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const fx = width * 0.32;
    const fy = height * 0.38;
    const reach = Math.hypot(width, height);

    const phase = loopPhase(options.timeSec, 4, 1);

    // Per-ray structural attributes fixed by rand (count is fixed → stable).
    type Ray = { a0: number; spread: number; color: string };
    const list: Ray[] = [];
    for (let i = 0; i < rays; i++) {
      list.push({
        a0: (i / rays) * Math.PI * 2,
        spread: 0.04 + rand() * 0.06,
        color: palette[Math.floor(rand() * palette.length)],
      });
    }

    for (const ray of list) {
      const a = ray.a0 + phase;
      ctx.fillStyle = ray.color;
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + Math.cos(a - ray.spread) * reach, fy + Math.sin(a - ray.spread) * reach);
      ctx.lineTo(fx + Math.cos(a + ray.spread) * reach, fy + Math.sin(a + ray.spread) * reach);
      ctx.closePath();
      ctx.fill();
    }
  },
};
