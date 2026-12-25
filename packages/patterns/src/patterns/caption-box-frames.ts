import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of caption boxes across the canvas width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 2, max: 7, step: 1, defaultValue: 3 },
  // Box footprint within its cell.
  { type: 'slider', key: 'boxFill', label: 'Box Fill', min: 0.6, max: 0.94, step: 0.02, defaultValue: 0.86 },
  // Outer frame thickness as a fraction of the box short side.
  { type: 'slider', key: 'outline', label: 'Frame Weight', min: 0.03, max: 0.07, step: 0.005, defaultValue: 0.04 },
  // Inset second rule offset, fraction of short side (0 = single rule).
  { type: 'slider', key: 'inset', label: 'Inner Rule', min: 0, max: 0.16, step: 0.01, defaultValue: 0.08 },
  // Granularity divides the cell size: higher = smaller, denser caption boxes.
  granularityParam({ label: 'Density' }),
];

/**
 * Caption Box Frames — rectangular narration caption boxes (the square-cornered
 * "narrator voice" boxes of comics) laid in a calm grid. Each box is a STROKED
 * rectangle with an optional inset inner rule, leaving the interior open for a
 * photo behind and caption text on top.
 */
// scheme-mode: semantic — bg base, rectangular frames from fg pool
export const captionBoxFrames: PatternGenerator = {
  name: 'caption-box-frames',
  displayName: 'Caption Box Frames',
  description: 'Grid of rectangular narration caption boxes with inset rules and open interiors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const boxFill = getParam(options, paramDefs, 'boxFill');
    const outline = getParam(options, paramDefs, 'outline');
    const inset = getParam(options, paramDefs, 'inset');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Tiling pattern: divide the cell size by granularity (higher = denser).
    const cell = Math.max(10, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;
    const start = Math.floor(rand() * fgColors.length);

    const bw = cell * boxFill;
    const bh = cell * boxFill * 0.6;
    // Floor the frame stroke at 2px: a 1px outline on big boxes leaves the grid
    // looking like faint hairlines on a full-size canvas (pgen#3357). Pairs with the
    // `outline` paramDef min bump (0.015 -> 0.03).
    const lineW = Math.max(2, Math.min(bw, bh) * outline);
    const ins = Math.min(bw, bh) * inset;

    ctx.lineJoin = 'miter';
    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        // Small per-box jitter so the narration boxes feel hand-placed.
        const jx = (rand() - 0.5) * cell * 0.06;
        const jy = (rand() - 0.5) * cell * 0.06;
        const cx = col * cell + ox + cell / 2 + jx;
        const cy = row * cell + oy + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.strokeStyle = fgColors[wrapIndex(start + col + row, fgColors.length)];
        ctx.lineWidth = lineW;
        const x = cx - bw / 2;
        const y = cy - bh / 2;
        ctx.strokeRect(x, y, bw, bh);

        // Inset inner rule for the classic double-ruled narration box.
        if (ins > 0.5) {
          ctx.lineWidth = Math.max(1, lineW * 0.55);
          ctx.strokeRect(x + ins, y + ins, bw - ins * 2, bh - ins * 2);
        }
      }
    }
  },
};
