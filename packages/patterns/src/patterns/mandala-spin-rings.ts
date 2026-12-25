import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Mandala Rings',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * mandala-spin-rings — concentric mandala rings of petal spokes that rotate,
 * with each successive ring turning the opposite way to its neighbour. The
 * counter-rotation makes the radial symmetry shear and re-align continuously,
 * like a turning prayer wheel viewed face-on.
 *
 * Motion: each ring's angular offset is loopPhase scaled by its index and
 * alternating sign; all rings complete an integer number of turns over the
 * loop so the figure snaps back to its start at t=4s.
 */
// scheme-mode: indexed — each ring's spokes take a different fgColor
export const mandalaSpinRings: PatternGenerator = {
  name: 'mandala-spin-rings',
  displayName: 'Mandala Spin Rings',
  description: 'Concentric rings of petal spokes that counter-rotate ring by ring, shearing and re-aligning the radial symmetry like a turning prayer wheel',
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
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ringCount = Math.max(2, Math.round(rings * granularity));
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    // Petals also breathe in size over the loop. (1 - cos) is 0 at the still
    // frame and non-zero at every mid-loop phase, so the figure differs from
    // t=0 even when an even-spoke ring's half-turn would otherwise be a
    // rotational symmetry — while staying seamless over the full loop.
    const breathe = (1 - Math.cos(phase)) / 2;

    // +4 extra rings so granularity scale-up always fills to the corners.
    for (let r = ringCount + 4; r >= 1; r--) {
      const ringR = (r / (ringCount + 4)) * maxR;
      const spokes = 6 + r * 2;
      const dir = r % 2 === 0 ? 1 : -1;
      const offset = dir * phase;
      const petalR = (maxR / (ringCount + 4)) * 0.55 * (0.6 + 0.4 * breathe);
      const color = palette[r % palette.length];
      ctx.fillStyle = color;
      for (let k = 0; k < spokes; k++) {
        const a = (k / spokes) * Math.PI * 2 + offset;
        const px = cx + Math.cos(a) * ringR;
        const py = cy + Math.sin(a) * ringR;
        ctx.beginPath();
        ctx.ellipse(px, py, petalR, petalR * 0.5, a, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
