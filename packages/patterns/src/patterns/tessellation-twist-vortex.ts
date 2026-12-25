import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'twistStrength',
    label: 'Twist Strength',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'swirlCycles',
    label: 'Swirl Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * tessellation-twist-vortex — a square tiling of small kite tiles carrying a fixed
 * radial twist (each tile pre-rotated more the further it sits from center, so
 * the field forms a frozen spiral vortex) that then rotates rigidly as a whole,
 * making the entire swirl revolve around the canvas center.
 *
 * Motion: per-tile rotation = loopPhase + normalizedRadius · twistStrength · 2π;
 * the loopPhase term spins the whole spiral by integer turns over the loop
 * (seamless), while the radius term is a time-constant offset that gives the
 * vortex its winding. Tile centers stay on a rigid lattice — distinct from
 * uniform pinwheel spin (radius-graded twist vs. equal blades) and from
 * translating waves.
 */
// scheme-mode: indexed — kite tiles indexed by radial ring into fgColors
export const tessellationTwistVortex: PatternGenerator = {
  name: 'tessellation-twist-vortex',
  displayName: 'Tessellation Twist Vortex',
  description: 'A kite-tile tiling pre-twisted by radius into a frozen spiral that then revolves rigidly around the center, sweeping the whole vortex around the canvas',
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
    const twistStrength = getParam(options, paramDefs, 'twistStrength');
    const swirlCycles = Math.round(getParam(options, paramDefs, 'swirlCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales tile size.
    const tile = Math.max(10, Math.round(28 * granularity));
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    const phase = loopPhase(options.timeSec, 4, swirlCycles);
    const cx0 = width / 2;
    const cy0 = height / 2;
    const maxDist = Math.hypot(width, height) / 2 + 1;
    const half = tile * 0.42;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + tile / 2;
        const cy = row * tile + tile / 2;
        const nr = Math.hypot(cx - cx0, cy - cy0) / maxDist;
        const rot = phase + nr * twistStrength * Math.PI * 2;
        const ring = Math.floor(nr * palette.length * 1.5);
        ctx.fillStyle = palette[((ring % palette.length) + palette.length) % palette.length];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        // Asymmetric kite (long nose, short tail) so the spinning tile reads its
        // orientation — a symmetric diamond would alias under 180° rotation.
        ctx.beginPath();
        ctx.moveTo(0, -half * 1.25);
        ctx.lineTo(half * 0.7, 0);
        ctx.lineTo(0, half * 0.5);
        ctx.lineTo(-half * 0.7, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  },
};
