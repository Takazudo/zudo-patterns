import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellsAcross',
    label: 'Cells Across (Granularity)',
    type: 'slider',
    min: 16,
    max: 128,
    step: 1,
    defaultValue: 48,
  },
  {
    key: 'rule',
    label: 'CA Rule',
    type: 'slider',
    min: 0,
    max: 255,
    step: 1,
    defaultValue: 90,
  },
  {
    key: 'colorBands',
    label: 'Color Bands',
    type: 'slider',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

// scheme-mode: indexed — row band index chooses the fg color
export const rule90TriangleField: PatternGenerator = {
  name: 'rule90-triangle-field',
  displayName: 'Rule 90 Triangle Field',
  description: 'An elementary cellular automaton (Rule 90 by default) growing the nested Sierpinski triangle field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseCells = getParam(options, paramDefs, 'cellsAcross');
    const ruleNum = Math.round(getParam(options, paramDefs, 'rule')) & 0xff;
    const colorBands = Math.max(1, Math.round(getParam(options, paramDefs, 'colorBands')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    // Granularity scales the cell grid width; higher = larger (fewer) cells.
    const cols = Math.max(8, Math.round(baseCells / granularity));
    const cellW = width / cols;
    const rows = Math.max(1, Math.ceil(height / cellW));

    // Bound the CA simulation cells to width*height (never a fixed large constant).
    const maxCells = width * height;
    const totalCells = cols * rows;
    const safeRows = totalCells > maxCells ? Math.max(1, Math.floor(maxCells / cols)) : rows;

    // Seed first row: single centered live cell, plus a few seed-driven sparks.
    let cur = new Uint8Array(cols);
    cur[cols >> 1] = 1;
    for (let i = 0; i < cols; i++) {
      // Consume rand() unconditionally to keep PRNG stable; sparse extra seeds.
      const spark = rand();
      if (spark > 0.94) cur[i] = 1;
    }

    const colorBase = Math.floor(colorStart);

    for (let r = 0; r < safeRows; r++) {
      const bandColor = fgColors[(colorBase + (r % colorBands)) % fgColors.length];
      ctx.fillStyle = bandColor;
      for (let c = 0; c < cols; c++) {
        if (cur[c]) {
          ctx.fillRect(c * cellW, r * cellW, Math.ceil(cellW), Math.ceil(cellW));
        }
      }
      // Apply the elementary CA rule to advance to the next row.
      const next = new Uint8Array(cols);
      for (let c = 0; c < cols; c++) {
        const l = cur[(c - 1 + cols) % cols];
        const m = cur[c];
        const rr = cur[(c + 1) % cols];
        const idx = (l << 2) | (m << 1) | rr;
        next[c] = (ruleNum >> idx) & 1;
      }
      cur = next;
    }
  },
};
