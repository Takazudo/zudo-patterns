import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'latticeDivisions',
    label: 'Lattice Divisions',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    // Width of the diagonal lattice ribbon that frames each diamond cell.
    type: 'slider',
    key: 'ribbon',
    label: 'Ribbon Weight',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    // Nested-diamond count inside each lattice cell.
    type: 'slider',
    key: 'nest',
    label: 'Nested Diamonds',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * samakaka-lattice — Angolan samakaka (samacaca) cloth: a diagonal diamond lattice
 * where crossing ribbons frame each rhombic cell, and each cell holds a stack of
 * nested diamonds in alternating palette colors for the bold national-dress motif.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const samakakaLattice: PatternGenerator = {
  name: 'samakaka-lattice',
  displayName: 'Samakaka Lattice',
  description: 'Diagonal diamond lattice of crossing ribbons framing nested rhombic motifs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'latticeDivisions');
    const ribbon = getParam(options, paramDefs, 'ribbon');
    const nest = Math.max(1, Math.round(getParam(options, paramDefs, 'nest')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const ribbonW = Math.max(1, cell * ribbon);

    // Draw nested diamonds per cell first.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const aIdx = Math.floor(rand() * fgColors.length);
        const bIdx = Math.floor(rand() * fgColors.length);
        const ribIdx = Math.floor(rand() * fgColors.length);

        const cxv = x + cell / 2;
        const cyv = y + cell / 2;
        const colA = fgColors[aIdx % fgColors.length];
        const colB = fgColors[bIdx % fgColors.length];

        for (let k = 0; k < nest; k++) {
          const half = (cell / 2) * (1 - k / (nest + 0.5));
          ctx.fillStyle = (k & 1) === 0 ? colA : colB;
          ctx.beginPath();
          ctx.moveTo(cxv, cyv - half);
          ctx.lineTo(cxv + half, cyv);
          ctx.lineTo(cxv, cyv + half);
          ctx.lineTo(cxv - half, cyv);
          ctx.closePath();
          ctx.fill();
        }

        // Crossing lattice ribbons through the cell center along both diagonals.
        ctx.strokeStyle = fgColors[ribIdx % fgColors.length];
        ctx.lineWidth = ribbonW;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + cell, y + cell);
        ctx.moveTo(x + cell, y);
        ctx.lineTo(x, y + cell);
        ctx.stroke();
      }
    }
  },
};
