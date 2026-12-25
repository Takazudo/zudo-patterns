import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lines',
    label: 'Streamline Count',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * streamline-drift — long flowing streamlines traced through a smooth vector
 * field, like a wind-map or fluid-dynamics diagram. The field undulates and the
 * lines' seeding offset drifts across the canvas, so the whole bundle of curves
 * migrates sideways and reshapes continuously.
 *
 * Motion: the field's undulation phase and the seed drift both advance a whole
 * number of cycles over the 4s loop (loopPhase), giving a seamless wraparound.
 */
// scheme-mode: indexed — each streamline takes the next fgColor
export const streamlineDrift: PatternGenerator = {
  name: 'streamline-drift',
  displayName: 'Streamline Drift',
  description: 'Long flowing streamlines traced through an undulating vector field like a wind map, the whole bundle migrating sideways and reshaping as the field and seed offset drift',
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
    const lines = Math.round(getParam(options, paramDefs, 'lines'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, driftCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.5, 2.6 * granularity);

    // granularity scales integration step resolution.
    const stepCount = Math.max(40, Math.floor(80 * granularity));
    const dt = width / stepCount;
    // Field frequency scales with granularity (finer ⇒ more wiggles).
    const freq = (Math.PI * 2.2 * granularity) / height;

    // Vertical seeding band drifts down-and-back over the loop.
    const drift = Math.sin(phase) * (height / lines) * 0.8;

    const extra = 4; // extend the line bundle past the edges
    for (let l = -extra; l < lines + extra; l++) {
      const seedY = (l + 0.5) * (height / lines) + drift;
      const color = palette[((l % palette.length) + palette.length) % palette.length];
      ctx.strokeStyle = color;
      ctx.beginPath();
      let x = -dt * 2;
      let y = seedY;
      ctx.moveTo(x, y);
      for (let i = 0; i < stepCount + 6; i++) {
        // Vector-field vertical velocity: undulates in x and over the loop.
        const vy =
          Math.sin(x * 0.02 + y * freq + phase) * 1.4 +
          Math.cos(x * 0.013 - phase * 1.3) * 1.2;
        x += dt;
        y += vy * dt * 0.5;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
