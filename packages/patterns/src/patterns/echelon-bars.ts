import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    // Receding staircase copies per bar.
    type: 'slider',
    key: 'stairCount',
    label: 'Stair Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    // Diagonal step per stair (px at granularity 1) — receding offset.
    type: 'slider',
    key: 'stairStep',
    label: 'Stair Step',
    min: 2,
    max: 22,
    step: 1,
    defaultValue: 8,
  },
  {
    // Bar width as a fraction of cell.
    type: 'slider',
    key: 'barWidth',
    label: 'Bar Width',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    // Per-stair darkening of receding copies.
    type: 'slider',
    key: 'depthDarken',
    label: 'Depth Darken',
    min: 0.05,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * Echelon Bars — a field of vertical bars arranged in echelon, each bar drawn
 * as a staircase of offset copies receding diagonally up-and-back and
 * darkening with depth. The staircase of offset copies behind each bar reads
 * as an extruded block casting itself backward. Drawn back-to-front so the
 * front (brightest) face caps the stack.
 */
// scheme-mode: semantic — bg + per-bar color (depth-darkened staircase copies) from fg pool
export const echelonBars: PatternGenerator = {
  name: 'echelon-bars',
  displayName: 'Echelon Bars',
  description: 'Vertical bars in echelon, each a diagonal staircase of receding offset copies for extruded depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const stairCount = Math.max(1, Math.round(getParam(options, paramDefs, 'stairCount')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / gridDivisions / granularity;
    const stairStep = getParam(options, paramDefs, 'stairStep') / granularity;
    const barWidthFrac = getParam(options, paramDefs, 'barWidth');
    const depthDarken = getParam(options, paramDefs, 'depthDarken');

    const barW = cell * barWidthFrac;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * cell + cell / 2 + ox;
        const baseY = row * cell + oy;

        // Unconditional rand draws.
        const colorIdx = Math.floor(rand() * fgColors.length);
        const heightFrac = 0.5 + rand() * 0.5;
        // Echelon: alternate rows shifted half a cell for the staggered look.
        const echelonShift = (row & 1) === 0 ? 0 : cell * 0.5;

        const x = baseX + echelonShift;
        if (x < -cell || x > width + cell) continue;
        if (baseY < -cell * 2 || baseY > height + cell * 2) continue;

        const color = fgColors[colorIdx % fgColors.length];
        const barH = cell * heightFrac;
        const topY = baseY + (cell - barH);

        // Back-to-front: deepest stair (s = stairCount-1) first/darkest.
        for (let s = stairCount - 1; s >= 0; s--) {
          const sx = x + s * stairStep;
          const sy = topY - s * stairStep;
          const color2 = s === 0 ? color : darken(color, Math.min(0.8, depthDarken * s));
          ctx.fillStyle = color2;
          ctx.fillRect(sx - barW / 2, sy, barW, barH);
        }
      }
    }
  },
};
