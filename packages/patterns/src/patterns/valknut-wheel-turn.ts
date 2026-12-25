import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reps',
    label: 'Valknut Reps',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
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
 * valknut-wheel-turn — a grid of filled Valknut glyphs (Odin's three interlocked
 * triangles) that turn steadily like a spoked wheel, the three triangles fading
 * up and down in sequence so the knot reads as rolling rather than just spinning.
 *
 * Motion: a global rotation phase turns each filled Valknut; a per-triangle alpha
 * wave (offset 120°) makes the lobes brighten in a rolling sequence. A small
 * sin-driven radius wobble that flips sign at the half-loop guarantees t=0 ≠ t=2
 * even when the 3-fold rotation nears a self-map. Integer spinCycles over 4s loop.
 */
// scheme-mode: indexed — each of the three triangles takes its own fgColor
export const valknutWheelTurn: PatternGenerator = {
  name: 'valknut-wheel-turn',
  displayName: 'Valknut Wheel Turn',
  description: "A grid of filled Odin's Valknut glyphs that turn like spoked wheels, the three interlocked triangles fading up and down in a rolling sequence",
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
    const reps = Math.round(getParam(options, paramDefs, 'reps'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const roll = loopPhase(options.timeSec, 4, 1);
    // Sign-flipping wobble: at the half-loop this is at its opposite extreme, so
    // even a 3-fold self-mapping rotation can't make t=0 match t=2.
    const wobble = Math.sin(roll / 2);
    const cell = Math.max(width, height) / Math.max(1, reps * granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const baseR = cell * 0.34;

    ctx.lineJoin = 'round';
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        for (let t = 0; t < 3; t++) {
          const triRot = phase + (t * (Math.PI * 2)) / 3;
          const off = baseR * 0.22;
          const ox = cx + Math.cos(phase + (t * Math.PI * 2) / 3) * off;
          const oy = cy + Math.sin(phase + (t * Math.PI * 2) / 3) * off;
          // Rolling brightness wave around the three lobes.
          const wave = (Math.sin(roll + (t * Math.PI * 2) / 3) + 1) / 2;
          ctx.fillStyle = withAlpha(palette[t % palette.length], 0.35 + wave * 0.6);
          const rad = baseR * (1 + wobble * 0.06);
          ctx.beginPath();
          for (let v = 0; v <= 3; v++) {
            const a = triRot - Math.PI / 2 + (v * (Math.PI * 2)) / 3;
            const px = ox + Math.cos(a) * rad;
            const py = oy + Math.sin(a) * rad;
            if (v === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
