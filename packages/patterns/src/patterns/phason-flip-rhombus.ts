import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flipStagger',
    label: 'Flip Stagger',
    min: 0,
    max: 100,
    step: 5,
    defaultValue: 45,
  },
  {
    type: 'slider',
    key: 'flipCycles',
    label: 'Flip Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * phason-flip-rhombus — a rhombus tiling reminiscent of a quasicrystal worm,
 * where each rhombus periodically performs a "phason flip": its shared vertex
 * slides across the cell so the lozenge rocks between its two diagonal
 * orientations, the way tiles rearrange under a phason mode.
 *
 * Motion: the flip parameter is a cosine of (loopPhase − a per-tile stagger), so
 * a flip front sweeps through the field rather than all tiles flipping at once.
 * Cell positions stay fixed — distinct from breathing scale and from rotation.
 */
// scheme-mode: indexed — each rhombus takes an fgColor by lattice index
export const phasonFlipRhombus: PatternGenerator = {
  name: 'phason-flip-rhombus',
  displayName: 'Phason Flip Rhombus',
  description: 'A rhombus tiling where each lozenge periodically performs a phason flip, rocking between its two diagonal orientations as a flip front sweeps across the field',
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
    const flipStagger = getParam(options, paramDefs, 'flipStagger') / 100;
    const flipCycles = Math.round(getParam(options, paramDefs, 'flipCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the rhombus cell.
    const cell = Math.max(14, Math.round(36 * granularity));
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const phase = loopPhase(options.timeSec, 4, flipCycles);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell;
        const y = row * cell;
        const stagger = ((col + row) * flipStagger) % 1;
        // 0 → left-leaning lozenge, 1 → right-leaning; flip rocks between them.
        const t = 0.5 - 0.5 * Math.cos(phase - stagger * Math.PI * 2);
        // The shared mid vertex slides horizontally across the cell.
        const midX = x + cell * (0.15 + 0.7 * t);
        ctx.fillStyle = palette[(((col + row) % palette.length) + palette.length) % palette.length];
        ctx.beginPath();
        ctx.moveTo(x, y + cell / 2);
        ctx.lineTo(midX, y);
        ctx.lineTo(x + cell, y + cell / 2);
        ctx.lineTo(midX, y + cell);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
