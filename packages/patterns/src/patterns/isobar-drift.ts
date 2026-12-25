import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'isobars',
    label: 'Isobar Count',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'centers',
    label: 'Pressure Centers',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam({ label: 'Chart Scale' }),
];

/**
 * isobar-drift — a barometric pressure chart of nested isobar rings whose high
 * and low pressure centers orbit slowly, so the concentric contour lines drift
 * and deform as the systems wander across the map.
 *
 * Motion: each pressure center is placed on a small circular orbit driven by
 * `phase`; one whole orbit over 4s keeps frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — alternating isobar rings cycle through fgColors
export const isobarDrift: PatternGenerator = {
  name: 'isobar-drift',
  displayName: 'Isobar Drift',
  description: 'A barometric chart of nested isobar rings that drift and deform as the high and low pressure centers slowly orbit the map',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const isobars = Math.round(getParam(options, paramDefs, 'isobars'));
    const centers = Math.round(getParam(options, paramDefs, 'centers'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const step = Math.max(2, Math.round(4 / granularity));
    const minDim = Math.min(width, height);

    // Orbiting pressure-center positions (structural count, time-driven motion).
    const cs: { x: number; y: number; sign: number }[] = [];
    for (let i = 0; i < centers; i++) {
      const baseAng = (i / centers) * Math.PI * 2;
      const ox = width * (0.35 + 0.15 * Math.cos(baseAng));
      const oy = height * (0.35 + 0.15 * Math.sin(baseAng));
      const orbit = minDim * 0.12;
      cs.push({
        x: ox + orbit * Math.cos(phase + baseAng),
        y: oy + orbit * Math.sin(phase + baseAng),
        sign: i % 2 === 0 ? 1 : -1,
      });
    }

    const ringW = minDim / isobars;
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Combined pressure field from all orbiting centers.
        let p = 0;
        for (const c of cs) {
          const r = Math.hypot(x - c.x, y - c.y);
          p += c.sign * r;
        }
        const ring = Math.floor(Math.abs(p) / ringW);
        ctx.fillStyle = withAlpha(palette[ring % palette.length], 0.92);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
