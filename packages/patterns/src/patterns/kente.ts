import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 28,
  },
  {
    key: 'warpBands',
    label: 'Warp Bands',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
    // Count of warp bands re-seeds the weave layout; key lacks a structural
    // substring so the heuristic would say 'stepped' — override to 'structural'.
    modulationProfile: 'structural',
  },
  {
    // Weft solid-block inset ratio: the solid weft block fills (1-2*inset) of the cell.
    // Hardcoded at 0.12 (kente.ts:84) — block fills 0.76 of cell (1 - 2*0.12 = 0.76).
    key: 'weftInset',
    label: 'Weft Inset',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.12,
    advanced: true,
  },
];

/**
 * Kente cloth — Ghanaian strip-weaving. Vertical warp bands of solid color
 * are interrupted, per woven cell, by horizontal weft block insertions drawn
 * from a small seeded motif table (solid, split, checker, stacked bars),
 * producing the characteristic interlocked woven grid.
 */
// scheme-mode: semantic — bg + warp bands and weft motif blocks from fg pool
export const kente: PatternGenerator = {
  name: 'kente',
  displayName: 'Kente',
  description: 'Woven kente-cloth strips of lengthwise color bands broken up by scattered crosswise motif blocks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(4, baseCell);
    const warpBands = getParam(options, paramDefs, 'warpBands');
    const weftInset = getParam(options, paramDefs, 'weftInset');

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    // Per warp-band color sequence: each vertical band gets a base warp color.
    const bandWidth = cell * warpBands;
    const warpColorOf = (xPos: number): string => {
      const band = Math.floor(xPos / bandWidth);
      return pick(band * 2 + 1);
    };

    for (let r = -1; r < rows - 1; r++) {
      const y = r * cell + oy;
      // weft motif selector per row, consumed unconditionally
      const motif = Math.floor(rand() * 4);
      const weftColor = pick(r * 3 + 2);
      const accent = pick(r * 3 + 5);
      for (let c = -1; c < cols - 1; c++) {
        const x = c * cell + ox;
        // base warp fill for the cell
        ctx.fillStyle = warpColorOf(x);
        ctx.fillRect(x, y, cell, cell);

        // alternating cells carry the weft insertion (checkerboard of motif cells)
        const woven = (r + c) % 2 === 0;
        if (woven) {
          ctx.fillStyle = weftColor;
          switch (motif) {
            case 0: // solid weft block, slightly inset
              ctx.fillRect(x + cell * weftInset, y + cell * weftInset, cell * (1 - 2 * weftInset), cell * (1 - 2 * weftInset));
              break;
            case 1: // horizontal split bars
              ctx.fillRect(x, y + cell * 0.15, cell, cell * 0.25);
              ctx.fillStyle = accent;
              ctx.fillRect(x, y + cell * 0.6, cell, cell * 0.25);
              break;
            case 2: { // checker inside the cell
              const h = cell / 2;
              ctx.fillRect(x, y, h, h);
              ctx.fillRect(x + h, y + h, cell - h, cell - h);
              ctx.fillStyle = accent;
              ctx.fillRect(x + h, y, cell - h, h);
              break;
            }
            default: { // stacked thin bars
              const bars = 3;
              for (let b = 0; b < bars; b++) {
                ctx.fillStyle = b % 2 === 0 ? weftColor : accent;
                ctx.fillRect(x, y + (b * cell) / bars, cell, cell / bars / 1.6);
              }
              break;
            }
          }
        }
      }
    }
  },
};
