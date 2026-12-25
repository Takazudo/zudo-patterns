import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'count',
    label: 'Petal Count',
    min: 12,
    max: 40,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * drifting-petals — blossom petals tumbling downward on a diagonal breeze, each
 * sliding down and looping back to the top to keep the fall continuous. Petals
 * also sway horizontally and spin as they fall, so no two land the same way.
 *
 * Motion: a single fall fraction `frac = (i/count + phase/2π) mod 1` advances
 * every petal down the canvas; because it wraps on the loop and each petal
 * re-enters at the top, t=0 and t=4s are identical. Horizontal sway and spin are
 * sinusoids of the same phase. rand fixes only each petal's lane + size.
 */
// scheme-mode: indexed — petals cycle through fgColors by index
export const driftingPetals: PatternGenerator = {
  name: 'drifting-petals',
  displayName: 'Drifting Petals',
  description: 'Blossom petals tumbling down a diagonal breeze, each swaying and spinning as it falls then looping back to the top for a continuous drift',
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
    const count = Math.round(getParam(options, paramDefs, 'count'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const turn = phase / (Math.PI * 2);

    // Granularity scales petal size — coarser knob = larger petals.
    const petalSize = (width / 14) * Math.min(2, granularity);

    // rand draws (structural only): one lane x + size jitter + spin offset per petal.
    const lanes: { x: number; size: number; spin: number; sway: number }[] = [];
    for (let i = 0; i < count + 4; i++) {
      lanes.push({
        x: options.rand() * width,
        size: 0.6 + options.rand() * 0.6,
        spin: options.rand() * Math.PI * 2,
        sway: 0.5 + options.rand() * 1.5,
      });
    }

    for (let i = 0; i < count; i++) {
      const lane = lanes[i];
      // Continuous fall fraction, staggered per petal, wrapping on the loop.
      const frac = (i / count + turn) % 1;
      const y = frac * (height + petalSize * 2) - petalSize;
      const sway = Math.sin(phase + i) * petalSize * lane.sway;
      const x = lane.x + sway;
      // Integer phase multiple keeps the spin loop-seamless (2 turns per loop).
      const angle = lane.spin + phase * 2;
      const s = petalSize * lane.size;
      const color = palette[i % palette.length];

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillStyle = color;
      // Teardrop petal via two arcs.
      ctx.beginPath();
      ctx.moveTo(0, -s);
      ctx.quadraticCurveTo(s * 0.7, 0, 0, s);
      ctx.quadraticCurveTo(-s * 0.7, 0, 0, -s);
      ctx.fill();
      ctx.restore();
    }
  },
};
