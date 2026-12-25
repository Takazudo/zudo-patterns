import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'registers',
    label: 'Register Rows',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'shiftCycles',
    label: 'Shift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * bit-shift-register — rows of binary cells (filled = 1, empty = 0) that shift
 * sideways one bit-cell per tick, so each row reads as a hardware shift register
 * clocking its contents along.
 *
 * Motion: the shift offset advances by an integer number of full row-widths over
 * the 4s loop (loopPhase), wrapping seamlessly so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — '1' bit cells one fg, the freshly-shifted-in head bit another
export const bitShiftRegister: PatternGenerator = {
  name: 'bit-shift-register',
  displayName: 'Bit Shift Register',
  description: 'Rows of binary 1/0 cells march sideways one bit at a time, each row clocking its contents along like a hardware shift register streaming data through the chip',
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
    const registers = Math.round(getParam(options, paramDefs, 'registers'));
    const shiftCycles = Math.round(getParam(options, paramDefs, 'shiftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const oneColor = palette[0];
    const headColor = palette[1 % palette.length];

    const rows = Math.max(3, Math.round(registers * granularity));
    const rowH = height / rows;
    const cellsPerRow = Math.max(6, Math.round(width / rowH));
    const cellW = width / cellsPerRow;

    // Structural per-row bit seeds drawn up front in a fixed count (rows + 4) so
    // the PRNG sequence is identical every frame — rand is structural only.
    const rowSeeds: number[] = [];
    for (let row = 0; row < rows + 4; row++) {
      rowSeeds.push(Math.floor(rand() * 1000));
    }

    const phase = loopPhase(options.timeSec, 4, shiftCycles);
    // Integer cell shift: total cells shifted over the loop = cellsPerRow * shiftCycles.
    const shiftCells = (phase / (2 * Math.PI)) * cellsPerRow;
    const headEdge = ((shiftCells % cellsPerRow) + cellsPerRow) % cellsPerRow;

    const gap = cellW * 0.12;

    for (let row = 0; row < rows + 4; row++) {
      const y = row * rowH + rowH * 0.18;
      const h = rowH * 0.64;
      const seed = rowSeeds[row];

      for (let c = 0; c < cellsPerRow; c++) {
        // Source bit after shifting (wrapped). Bit value from deterministic hash
        // of source index + row seed, so the content is stable and just scrolls.
        const shifted = Math.floor(c - shiftCells);
        const srcIdx = ((shifted % cellsPerRow) + cellsPerRow) % cellsPerRow;
        const bit = ((srcIdx * 73 + seed) % 100) / 100 > 0.5;
        if (!bit) continue;

        // The cell at the leading (left) shift edge is the bright head bit.
        const isHead = Math.abs(c - headEdge) < 1.0;
        const x = c * cellW + gap;
        ctx.fillStyle = isHead ? headColor : withAlpha(oneColor, 0.85);
        ctx.fillRect(x, y, cellW - gap * 2, h);
      }
    }
  },
};
