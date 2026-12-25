import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blockDivisions',
    label: 'Block Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    // Threads per block — the warp/weft hatch density inside each woven cell.
    type: 'slider',
    key: 'threads',
    label: 'Threads per Block',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    // Chance a block carries a floating "adwene" motif square instead of plain weave.
    type: 'slider',
    key: 'motifChance',
    label: 'Motif Density',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * kente-adweneasa — Asante "adweneasa" (fully-decorated) kente: a checkerboard of
 * woven blocks, each filled with fine warp/weft thread hatching in two alternating
 * palette colors, with scattered inlaid motif squares floating on a contrasting field.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const kenteAdweneasa: PatternGenerator = {
  name: 'kente-adweneasa',
  displayName: 'Kente Adweneasa',
  description: 'Fully-decorated kente weave: hatched warp/weft blocks with inlaid motif squares',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'blockDivisions');
    const threads = Math.max(2, Math.round(getParam(options, paramDefs, 'threads')));
    const motifChance = getParam(options, paramDefs, 'motifChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const step = cell / threads;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const aIdx = Math.floor(rand() * fgColors.length);
        const bIdx = Math.floor(rand() * fgColors.length);
        const motifRoll = rand();
        const motifIdx = Math.floor(rand() * fgColors.length);

        const warpVertical = ((row + col) & 1) === 0;
        const colA = fgColors[aIdx % fgColors.length];
        const colB = fgColors[bIdx % fgColors.length];

        // Hatched weave: alternating thread stripes oriented per block.
        for (let t = 0; t < threads; t++) {
          ctx.fillStyle = (t & 1) === 0 ? colA : colB;
          if (warpVertical) {
            ctx.fillRect(x + t * step, y, step, cell);
          } else {
            ctx.fillRect(x, y + t * step, cell, step);
          }
        }

        // Floating inlaid motif square (adwene) centered in the block.
        if (motifRoll < motifChance) {
          const m = cell * 0.42;
          ctx.fillStyle = fgColors[motifIdx % fgColors.length];
          ctx.fillRect(x + (cell - m) / 2, y + (cell - m) / 2, m, m);
        }
      }
    }
  },
};
