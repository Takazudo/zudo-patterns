import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Ring Count',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes per Ring',
    min: 6,
    max: 24,
    step: 2,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * illusion-spin-wheel — concentric annular rings of alternating-colour spokes
 * that counter-rotate ring-by-ring. Adjacent rings turn in opposite directions,
 * and the eye fuses the shear between them into the classic "rotating snakes"
 * peripheral wheel illusion.
 *
 * Motion: each ring rotates one full turn over the 4s loop (sign alternating by
 * ring index), so t=0 and t=4s share the same spoke offsets — seamless.
 */
// scheme-mode: indexed — spokes alternate between two fgColors picked per ring
export const illusionSpinWheel: PatternGenerator = {
  name: 'illusion-spin-wheel',
  displayName: 'Illusion Spin Wheel',
  description: 'Concentric spoke rings that counter-rotate ring by ring, fusing into a rotating-snakes wheel that appears to spin in two directions at once',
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

    const { width, height, rand } = options;
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // granularity widens/narrows the angular detail by subdividing each spoke
    // wedge; higher granularity = more arc segments per spoke (crisper edges).
    const subdiv = Math.max(1, Math.round(granularity * 2));

    // Structural-only: pick a per-ring colour pairing once at render setup.
    const colorBase = Math.floor(rand() * palette.length);

    for (let r = rings; r >= 1; r--) {
      const outer = (maxR * (r + 0.4)) / (rings + 0.4);
      const dir = r % 2 === 0 ? 1 : -1;
      const ringPhase = phase * dir;
      const cA = palette[(colorBase + r) % palette.length];
      const cB = palette[(colorBase + r + 1) % palette.length];

      const total = spokes * subdiv;
      for (let s = 0; s < total; s++) {
        const a0 = (s / total) * Math.PI * 2 + ringPhase;
        const a1 = ((s + 1) / total) * Math.PI * 2 + ringPhase;
        // Two-colour alternation keyed to the underlying spoke (not subdivision).
        const spokeIndex = Math.floor(s / subdiv);
        ctx.fillStyle = spokeIndex % 2 === 0 ? cA : cB;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, outer, a0, a1 + 0.005);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
