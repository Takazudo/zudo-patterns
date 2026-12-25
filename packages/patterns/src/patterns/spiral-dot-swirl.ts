import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arms',
    label: 'Spiral Arms',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'dotsPerArm',
    label: 'Dots Per Arm',
    min: 14,
    max: 40,
    step: 1,
    defaultValue: 26,
  },
  {
    type: 'slider',
    key: 'swirlCycles',
    label: 'Swirl Cycles',
    min: 1,
    max: 3,
    // Odd-only (1 or 3): an even cycle count makes a 2s half-loop coincide with
    // a whole sub-period, freezing the apparent motion at the loop midpoint.
    step: 2,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * spiral-dot-swirl — one or more Archimedean spiral arms of evenly spaced dots
 * radiating from the canvas center; the whole galaxy of dots rotates about the
 * center, dots growing larger as they spiral outward.
 *
 * Motion: a single angular offset from loopPhase rotates every dot about the
 * center; integer cycles return the spiral to its start at t=0 ≡ t=4s.
 */
// scheme-mode: indexed — successive dots along each arm cycle through the palette
export const spiralDotSwirl: PatternGenerator = {
  name: 'spiral-dot-swirl',
  displayName: 'Spiral Dot Swirl',
  description: 'Archimedean spiral arms of evenly spaced dots radiating from the center and rotating as one galaxy, dots growing larger toward the rim',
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
    const arms = Math.round(getParam(options, paramDefs, 'arms'));
    const dotsPerArm = Math.round(getParam(options, paramDefs, 'dotsPerArm'));
    const swirlCycles = Math.round(getParam(options, paramDefs, 'swirlCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, swirlCycles);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) * 0.55;
    // Granularity controls how tightly the spiral winds: bigger = tighter coils.
    const turns = 2.4 * granularity;

    for (let a = 0; a < arms; a++) {
      const armOffset = (a / arms) * Math.PI * 2;
      for (let i = 1; i <= dotsPerArm; i++) {
        const t = i / dotsPerArm;
        const r = t * maxR;
        const angle = armOffset + t * turns * Math.PI * 2 + phase;
        const dx = cx + Math.cos(angle) * r;
        const dy = cy + Math.sin(angle) * r;
        const dotR = 1 + t * 4;
        ctx.fillStyle = palette[(i + a) % palette.length];
        ctx.beginPath();
        ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
