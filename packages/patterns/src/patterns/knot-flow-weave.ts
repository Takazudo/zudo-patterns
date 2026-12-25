import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Knot Cells',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * knot-flow-weave — a square lattice of interlocking Celtic-knot cells whose
 * over-under crossings travel along the cords, so the woven band appears to
 * flow endlessly through the knot.
 *
 * Motion: a phase advances along each diagonal cord; where it crosses, the
 * strand drawn on top swaps in a moving pattern, producing the flowing
 * over-under illusion. Integer flowCycles over the 4s loop keep t=0 ≡ t=4s.
 */
// scheme-mode: indexed — alternating cord strands pull two colors from fgColors
export const knotFlowWeave: PatternGenerator = {
  name: 'knot-flow-weave',
  displayName: 'Knot Flow Weave',
  description: 'A lattice of interlocking Celtic-knot cells whose over-under crossings travel along the diagonal cords, making the woven band flow endlessly',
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
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, flowCycles);
    const cell = Math.max(width, height) / Math.max(1, cells * granularity);
    const cord = fgColors[0] ?? bg;
    const cordAlt = fgColors[1 % fgColors.length] ?? cord;
    const lift = fgColors[2 % fgColors.length] ?? cordAlt;

    const band = Math.max(2, cell * 0.18);
    ctx.lineCap = 'round';

    // +4 over-scan rows/cols so the moving weave never reveals an edge gap.
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell;
        const y = r * cell;
        // Two diagonal cords per cell form the basic knot crossing.
        const drawDiag = (down: boolean, color: string, on: boolean) => {
          ctx.strokeStyle = on ? color : withAlpha(color, 0.45);
          ctx.lineWidth = band;
          ctx.beginPath();
          if (down) {
            ctx.moveTo(x, y);
            ctx.lineTo(x + cell, y + cell);
          } else {
            ctx.moveTo(x + cell, y);
            ctx.lineTo(x, y + cell);
          }
          ctx.stroke();
        };
        // Traveling over-under: which diagonal sits on top oscillates by phase.
        const over = Math.sin(phase + (r + c) * 0.9) > 0;
        drawDiag(true, cord, over);
        drawDiag(false, cordAlt, !over);
        // Moving highlight node at the crossing point.
        const glow = (Math.sin(phase * 1.5 + (r - c) * 0.7) + 1) / 2;
        ctx.fillStyle = withAlpha(lift, 0.2 + glow * 0.6);
        ctx.beginPath();
        ctx.arc(x + cell / 2, y + cell / 2, band * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
