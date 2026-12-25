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
 * valknut-rotate — a grid of Valknut glyphs, each three interlocked triangles
 * of Odin, that rotate as a whole while the three triangles also slowly
 * counter-spin, so the locked knot turns like a slow wheel.
 *
 * Motion: a global rotation phase turns each Valknut; the inner triangles add a
 * smaller counter-rotation for a gear-like interlock. Integer spinCycles over
 * 4s keep it loop-seamless.
 */
// scheme-mode: indexed — the three triangles of each Valknut take three fgColors
export const valknutRotate: PatternGenerator = {
  name: 'valknut-rotate',
  displayName: 'Valknut Rotate',
  description: "A grid of Odin's Valknut glyphs whose three interlocked triangles rotate as a whole while counter-spinning, turning like a slow locked wheel",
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
        // Three triangles, offset by 120°, each nudged outward to interlock.
        for (let t = 0; t < 3; t++) {
          const triRot = phase + (t * (Math.PI * 2)) / 3 - phase * 0.5;
          const off = baseR * 0.22;
          const ox = cx + Math.cos(phase + (t * Math.PI * 2) / 3) * off;
          const oy = cy + Math.sin(phase + (t * Math.PI * 2) / 3) * off;
          ctx.strokeStyle = withAlpha(palette[t % palette.length], 0.9);
          ctx.lineWidth = Math.max(1, baseR * 0.12);
          ctx.beginPath();
          for (let v = 0; v <= 3; v++) {
            const a = triRot - Math.PI / 2 + (v * (Math.PI * 2)) / 3;
            const px = ox + Math.cos(a) * baseR;
            const py = oy + Math.sin(a) * baseR;
            if (v === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
      }
    }
  },
};
