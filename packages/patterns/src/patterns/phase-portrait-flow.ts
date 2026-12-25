import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'particles',
    label: 'Particle Count',
    min: 24,
    max: 96,
    step: 4,
    defaultValue: 60,
  },
  {
    type: 'slider',
    key: 'orbitCycles',
    label: 'Orbit Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * phase-portrait-flow — a dynamical-systems phase portrait: tracer particles
 * advect along a spiral-sink vector field, each leaving a short comet tail.
 * Particles wind inward around the fixed point and are recycled at the same
 * spot they started, so the swirling flow loops without any pop.
 *
 * Motion: every particle's angular position is a function of loopPhase plus its
 * fixed offset, so the whole swarm returns to its t=0 configuration at t=4s.
 */
// scheme-mode: indexed — particle tails coloured by orbit band into fgColors
export const phasePortraitFlow: PatternGenerator = {
  name: 'phase-portrait-flow',
  displayName: 'Phase Portrait Flow',
  description: 'A dynamical-systems phase portrait where tracer particles advect along a spiral-sink field, winding inward around the fixed point with comet tails and recycling seamlessly',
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
    const particles = Math.round(getParam(options, paramDefs, 'particles'));
    const orbitCycles = Math.round(getParam(options, paramDefs, 'orbitCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, orbitCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.min(width, height) * 0.46;
    const dotR = Math.max(1.2, 2.6 * granularity);
    const tailSegs = 8;

    for (let p = 0; p < particles; p++) {
      // Structural start parameters from the fixed index (no rand for motion).
      const r0 = ((p * 0.6180339) % 1) * 0.9 + 0.08; // golden-ratio spread
      const a0 = (p / particles) * Math.PI * 2;
      // Radius oscillates in/out seamlessly; angle winds with the loop phase.
      const winding = 3.0; // turns per full radial cycle — the spiral tightness
      const color = palette[p % palette.length];

      for (let s = tailSegs; s >= 0; s--) {
        const lag = s * 0.06;
        const rr = r0 * (0.55 + 0.45 * Math.cos(phase - lag));
        const ang = a0 + (phase - lag) * winding;
        const x = cx + Math.cos(ang) * rr * maxR;
        const y = cy + Math.sin(ang) * rr * maxR;
        const alpha = (1 - s / (tailSegs + 1)) * 0.85;
        ctx.fillStyle = withAlpha(color, alpha);
        ctx.beginPath();
        ctx.arc(x, y, dotR * (1 - s / (tailSegs + 2)), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
