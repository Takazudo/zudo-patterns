import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arms',
    label: 'Spiral Arms',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'dots',
    label: 'Dots per Arm',
    min: 12,
    max: 48,
    step: 2,
    defaultValue: 28,
  },
  granularityParam(),
];

/**
 * dot-vortex-spiral — several logarithmic spiral arms of dots winding out from
 * the center, the whole vortex rotating while each dot pulses in size based on
 * its radius, so the swarm appears to swirl and twinkle inward.
 *
 * Motion: the spiral rotates one full turn over the 4s loop (seamless); a
 * radius-driven pulse term twinkles dots as the arms sweep.
 */
// scheme-mode: indexed — spiral arms cycle fgColors per arm
export const dotVortexSpiral: PatternGenerator = {
  name: 'dot-vortex-spiral',
  displayName: 'Dot Vortex Spiral',
  description: 'Logarithmic spiral arms of dots winding out from the center while the whole vortex rotates and the dots twinkle, like a swirling galaxy of points',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const arms = Math.round(getParam(options, paramDefs, 'arms'));
    const dots = Math.round(getParam(options, paramDefs, 'dots'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) * 0.55;
    const baseDot = (Math.min(width, height) * 0.018) / granularity;

    // One full vortex rotation per loop; +0.3 turn so t=0 is mid-spin.
    const spin = loopPhase(options.timeSec, 4, 1) + Math.PI * 0.6;
    const twist = 3.2;

    for (let a = 0; a < arms; a++) {
      const color = palette[a % palette.length];
      const armOffset = (a / arms) * Math.PI * 2;
      for (let i = 1; i <= dots; i++) {
        const f = i / dots;
        const radius = f * maxR;
        // Logarithmic-ish winding: angle grows with radius fraction.
        const angle = armOffset + spin + f * twist * Math.PI * 2;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;
        // Twinkle: dots pulse based on radius + spin phase.
        const tw = (Math.sin(f * 12 - spin * 3) + 1) / 2;
        const dotR = baseDot * (1 + f * 1.5) * (0.6 + 0.4 * tw);
        ctx.fillStyle = withAlpha(color, 0.5 + 0.5 * tw);
        ctx.beginPath();
        ctx.arc(x, y, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
