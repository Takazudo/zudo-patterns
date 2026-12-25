import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'gridCells',
    label: 'Grid Cells',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  granularityParam(),
  {
    // Probability a cell is "inked" (filled) vs left as ground — square-Kufic density.
    key: 'inkDensity',
    label: 'Ink Density',
    type: 'slider',
    min: 0.2,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.5,
  },
  {
    // Mortar gap between blocks as fraction of cell size.
    key: 'mortar',
    label: 'Mortar Gap',
    type: 'slider',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    // Number of distinct ink colors drawn from the fg pool.
    key: 'inkColors',
    label: 'Ink Colors',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
];

/**
 * Square Kufic Weave — a blocky, right-angled lattice evoking square-Kufic
 * calligraphy: a coarse grid of inked vs ground cells where inked blocks bias
 * toward their orthogonal neighbours, producing woven horizontal/vertical bars.
 * STATIC.
 */
// scheme-mode: semantic — bg ground + inked block colors from fg pool
export const squareKuficWeave: PatternGenerator = {
  name: 'square-kufic-weave',
  displayName: 'Square Kufic Weave',
  description: 'Blocky right-angled square-Kufic lattice of inked and ground cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridCells = getParam(options, paramDefs, 'gridCells');
    const granularity = getParam(options, paramDefs, 'granularity');
    const inkDensity = getParam(options, paramDefs, 'inkDensity');
    const mortar = getParam(options, paramDefs, 'mortar');
    const inkColors = Math.max(1, Math.round(getParam(options, paramDefs, 'inkColors')));

    const cell = Math.max(width, height) / gridCells / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const gap = cell * mortar;
    const block = cell - gap;

    const palette = fgColors.slice(0, inkColors);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Determine "inked" state. Bias toward woven bars: cells on alternating
        // bands (every other row or column) get a higher ink chance.
        const onBar = (row & 1) === 0 || (col & 1) === 0;
        const threshold = onBar ? inkDensity : inkDensity * 0.5;
        const r = rand();
        const colorPick = Math.floor(rand() * palette.length);

        if (r < threshold) {
          const color = palette[colorPick % palette.length];
          ctx.fillStyle = color;
          ctx.fillRect(x + gap / 2, y + gap / 2, block, block);
          // Light bevel on the top-left edge.
          ctx.fillStyle = withAlpha(lighten(color, 0.4), 0.3);
          ctx.fillRect(x + gap / 2, y + gap / 2, block, Math.max(1, block * 0.15));
        }
      }
    }
  },
};
