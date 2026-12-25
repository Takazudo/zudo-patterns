import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
  {
    // Octagon inset — fraction of the cell trimmed at each corner to form the
    // octagon (0.5 = regular octagon edge balance).
    key: 'cornerCut',
    label: 'Corner Cut',
    type: 'slider',
    min: 0.2,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.32,
  },
  {
    // Size of the small square tile sitting in the gaps between octagons.
    key: 'squareRatio',
    label: 'Square Ratio',
    type: 'slider',
    min: 0.25,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.46,
  },
  {
    // Outline weight around each octagon, as a fraction of the cell.
    key: 'outline',
    label: 'Tile Outline',
    type: 'slider',
    min: 0,
    max: 0.06,
    step: 0.005,
    defaultValue: 0.018,
    advanced: true,
  },
];

/**
 * Interlaced Octagon Tile — the classic Islamic 4.8.8 tessellation: a field of
 * regular octagons with small rotated squares filling the interstitial gaps,
 * two color families interlocking on the lattice. STATIC.
 */
// scheme-mode: semantic — bg + octagon/square tile colors from fg pool
export const interlacedOctagonTile: PatternGenerator = {
  name: 'interlaced-octagon-tile',
  displayName: 'Interlaced Octagon Tile',
  description: 'Octagon-and-square tessellation with interlocking gap squares',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cornerCut = getParam(options, paramDefs, 'cornerCut');
    const squareRatio = getParam(options, paramDefs, 'squareRatio');
    const outline = getParam(options, paramDefs, 'outline');

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const cut = cell * cornerCut;
    const lineWidth = Math.max(0.5, cell * outline);

    // Octagons centered on each cell.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const octColor = fgColors[pick];

        const x0 = cx - cell / 2;
        const y0 = cy - cell / 2;
        const x1 = cx + cell / 2;
        const y1 = cy + cell / 2;

        ctx.beginPath();
        ctx.moveTo(x0 + cut, y0);
        ctx.lineTo(x1 - cut, y0);
        ctx.lineTo(x1, y0 + cut);
        ctx.lineTo(x1, y1 - cut);
        ctx.lineTo(x1 - cut, y1);
        ctx.lineTo(x0 + cut, y1);
        ctx.lineTo(x0, y1 - cut);
        ctx.lineTo(x0, y0 + cut);
        ctx.closePath();
        ctx.fillStyle = octColor;
        ctx.fill();
        if (outline > 0) {
          ctx.strokeStyle = withAlpha(darken(octColor, 0.4), 0.6);
          ctx.lineWidth = lineWidth;
          ctx.stroke();
        }
      }
    }

    // Interstitial squares at the cell corners (rotated 45°), filling the gaps.
    const sq = cell * squareRatio * cornerCut;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell;
        const cy = row * cell + oy + cell;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const sqColor = fgColors[(pick + 3) % fgColors.length];

        ctx.beginPath();
        ctx.moveTo(cx, cy - sq);
        ctx.lineTo(cx + sq, cy);
        ctx.lineTo(cx, cy + sq);
        ctx.lineTo(cx - sq, cy);
        ctx.closePath();
        ctx.fillStyle = sqColor;
        ctx.fill();
      }
    }
  },
};
