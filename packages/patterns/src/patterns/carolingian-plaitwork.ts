import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    // Number of diagonal plait strands woven per cell (over-under count).
    key: 'strandCount',
    label: 'Strand Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  {
    // Per-strand color rotation offset into the fg pool.
    key: 'colorSpread',
    label: 'Color Spread',
    type: 'slider',
    min: 0,
    max: 3,
    step: 1,
    defaultValue: 1,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Carolingian plaitwork — diagonal over-under plaited bands on a square grid,
 * evoking the interlaced ribbon borders of Carolingian manuscript illumination.
 * Each cell draws two crossing diagonal strands; an alternating over/under
 * checker pattern gives the woven illusion. Exactly two exposed structural
 * params beyond granularity (cellDivisions, bandWidth) plus advanced knobs.
 */
// scheme-mode: semantic — bg + plait ribbon colors from fg pool
export const carolingianPlaitwork: PatternGenerator = {
  name: 'carolingian-plaitwork',
  displayName: 'Carolingian Plaitwork',
  description: 'Diagonal over-under plaited ribbon bands on a square grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const bandWidthFactor = getParam(options, paramDefs, 'bandWidth');
    const strandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'strandCount')));
    const colorSpread = Math.round(getParam(options, paramDefs, 'colorSpread'));

    // Consume one rand() unconditionally for a global weave-phase flip.
    const phaseFlip = rand() > 0.5 ? 1 : 0;

    const band = cell * bandWidthFactor;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';

    // Draw both diagonal directions per parity so the over/under alternates.
    for (let pass = 0; pass < 2; pass++) {
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const x = col * cell + ox;
          const y = row * cell + oy;
          if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

          const over = ((row + col + phaseFlip) & 1) === pass;
          if (!over) continue;

          // Strand color cycles by diagonal index.
          const diagIndex = Math.abs(row + col * 2);
          const colorIdx = (diagIndex * (colorSpread + 1)) % fgColors.length;
          const color = fgColors[colorIdx];

          // Two crossing diagonals through the cell, drawn as thick ribbons
          // with a darker shadow border underneath for depth.
          for (let s = 0; s < strandCount; s++) {
            const t = strandCount === 1 ? 0.5 : s / (strandCount - 1);
            const off = (t - 0.5) * cell * 0.6;
            const slash = ((row + col) & 1) === 0;
            const ax = slash ? x : x + cell;
            const ay = y;
            const bx = slash ? x + cell : x;
            const by = y + cell;

            ctx.strokeStyle = withAlpha(darken(color, 0.4), 0.5);
            ctx.lineWidth = band + 2;
            ctx.beginPath();
            ctx.moveTo(ax + off, ay);
            ctx.lineTo(bx + off, by);
            ctx.stroke();

            ctx.strokeStyle = color;
            ctx.lineWidth = band;
            ctx.beginPath();
            ctx.moveTo(ax + off, ay);
            ctx.lineTo(bx + off, by);
            ctx.stroke();
          }
        }
      }
    }
  },
};
