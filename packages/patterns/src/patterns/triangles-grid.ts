import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

// Fg color index options (0..6 covering the 7 fg palette slots)
const COLOR_IDX_OPTIONS = [0, 1, 2, 3, 4, 5, 6].map((v) => ({ value: v, label: `Color ${v + 1}` }));

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    // Color for even-parity (row+col even) triangles — index into shuffled fg palette
    key: 'colorA',
    label: 'Color A',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
  {
    // Color for odd-parity (row+col odd) triangles — index into shuffled fg palette
    key: 'colorB',
    label: 'Color B',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
];

/**
 * Up/down triangle tessellation — divides a grid of rectangles into two triangles each,
 * alternating up-pointing and down-pointing fills for a clean interlocking tile.
 */
// scheme-mode: semantic
export const trianglesGrid: PatternGenerator = {
  name: 'triangles-grid',
  displayName: 'Triangles Grid',
  description: 'Up/down triangle tessellation filling the canvas with interlocking triangular tiles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    // Anchor the square grid about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". Square cell → single offset on both axes. The (row+col) parity that
    // alternates colors is index-based and unaffected. At cellSize default it vanishes.
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const colorAIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorA')), fgColors.length - 1);
    const colorBIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorB')), fgColors.length - 1);
    const colorA = fgColors[colorAIdx];
    const colorB = fgColors[colorBIdx];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;
        const w = cellSize;
        const h = cellSize;

        // Upper-left triangle (points up)
        ctx.fillStyle = (row + col) % 2 === 0 ? colorA : colorB;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y);
        ctx.lineTo(x, y + h);
        ctx.closePath();
        ctx.fill();

        // Lower-right triangle (points down)
        ctx.fillStyle = (row + col) % 2 === 0 ? colorB : colorA;
        ctx.beginPath();
        ctx.moveTo(x + w, y);
        ctx.lineTo(x + w, y + h);
        ctx.lineTo(x, y + h);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
