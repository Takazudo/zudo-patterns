import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threads',
    label: 'Warp Threads',
    min: 8,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'shiftCycles',
    label: 'Shift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * ikat-weave-shift — a patola/ikat lattice where the characteristic feathered
 * blur is animated: each warp column's dye-blocks slide vertically out of phase
 * with its neighbours, so the resist-dyed motifs shimmer and "wobble" the way
 * mis-registered ikat threads do when the cloth shifts on the loom.
 *
 * Motion: per-column vertical offset is loopPhase scaled by a fixed per-column
 * factor; every column completes an integer set of block-jumps per loop so the
 * weave realigns at t=4s.
 */
// scheme-mode: indexed — dye blocks step through fgColors per cell
export const ikatWeaveShift: PatternGenerator = {
  name: 'ikat-weave-shift',
  displayName: 'Ikat Weave Shift',
  description: 'A patola lattice whose warp columns slide their dye-blocks out of phase, making the resist-dyed motifs shimmer like mis-registered ikat threads on a loom',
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
    const threads = Math.round(getParam(options, paramDefs, 'threads'));
    const shiftCycles = Math.round(getParam(options, paramDefs, 'shiftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(4, Math.round(threads * granularity));
    const rows = cols;
    const cellW = width / cols;
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, shiftCycles);

    // +4 columns and rows so the wrapped vertical slide never bares an edge.
    for (let cx = 0; cx < cols + 4; cx++) {
      const x = cx * cellW;
      if (x > width) break;
      // Alternating-sign per-column slide; amplitude one cell per cycle.
      const dir = cx % 2 === 0 ? 1 : -1;
      const slide = dir * (phase / (Math.PI * 2)) * cellH * (1 + (cx % 3));
      for (let cyi = -2; cyi < rows + 4; cyi++) {
        let y = cyi * cellH + slide;
        y = ((y % (height + cellH)) + height + cellH) % (height + cellH) - cellH;
        // Diamond dye-block — the feathered ikat motif.
        const color = palette[wrapIndex(cx + cyi, palette.length)];
        ctx.fillStyle = color;
        const mx = x + cellW * 0.5;
        const my = y + cellH * 0.5;
        ctx.beginPath();
        ctx.moveTo(mx, y);
        ctx.lineTo(x + cellW, my);
        ctx.lineTo(mx, y + cellH);
        ctx.lineTo(x, my);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
