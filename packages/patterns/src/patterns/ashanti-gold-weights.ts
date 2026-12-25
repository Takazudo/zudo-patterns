import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'weightDivisions',
    label: 'Weight Divisions',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    // Concentric lozenge rings per goldweight motif.
    type: 'slider',
    key: 'rings',
    label: 'Lozenge Rings',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    // Corner-stud chance — small filled squares cast at the cell corners (lost-wax studs).
    type: 'slider',
    key: 'studChance',
    label: 'Corner Studs',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * ashanti-gold-weights — Asante (Ashanti) lost-wax goldweight motifs: a grid of nested
 * concentric lozenges (diamonds) alternating palette colors, with small cast studs at
 * the cell corners, evoking the geometric brass weights used for weighing gold dust.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const ashantiGoldWeights: PatternGenerator = {
  name: 'ashanti-gold-weights',
  displayName: 'Ashanti Gold Weights',
  description: 'Grid of nested concentric lozenge goldweight motifs with cast corner studs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'weightDivisions');
    const rings = Math.max(2, Math.round(getParam(options, paramDefs, 'rings')));
    const studChance = getParam(options, paramDefs, 'studChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const studS = cell * 0.16;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const aIdx = Math.floor(rand() * fgColors.length);
        const bIdx = Math.floor(rand() * fgColors.length);
        const studIdx = Math.floor(rand() * fgColors.length);
        const studRoll = rand();

        const cxv = x + cell / 2;
        const cyv = y + cell / 2;
        const colA = fgColors[aIdx % fgColors.length];
        const colB = fgColors[bIdx % fgColors.length];

        // Nested lozenges, largest first (back-to-front).
        for (let k = 0; k < rings; k++) {
          const half = (cell / 2) * (1 - k / rings);
          ctx.fillStyle = (k & 1) === 0 ? colA : colB;
          ctx.beginPath();
          ctx.moveTo(cxv, cyv - half);
          ctx.lineTo(cxv + half, cyv);
          ctx.lineTo(cxv, cyv + half);
          ctx.lineTo(cxv - half, cyv);
          ctx.closePath();
          ctx.fill();
        }

        // Cast corner studs.
        if (studRoll < studChance) {
          ctx.fillStyle = fgColors[studIdx % fgColors.length];
          ctx.fillRect(x, y, studS, studS);
          ctx.fillRect(x + cell - studS, y, studS, studS);
          ctx.fillRect(x, y + cell - studS, studS, studS);
          ctx.fillRect(x + cell - studS, y + cell - studS, studS, studS);
        }
      }
    }
  },
};
