import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 20, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'shadowLen', label: 'Shadow Length', min: 0.2, max: 1.6, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'tileFrac', label: 'Tile Fill', min: 0.4, max: 0.95, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'shadowDark', label: 'Shadow Darkness', min: 0.2, max: 0.7, step: 0.05, defaultValue: 0.45 },
  colorOffsetParam(),
];

/**
 * Long-shadow tiles — the flat-design "long shadow" depth trick: each grid cell
 * holds a colored square casting a hard 45° shadow toward the bottom-right that
 * fades to the background. Shadows are drawn back-to-front (far cells first) so
 * a nearer tile's body overlaps a farther tile's shadow, reinforcing depth. The
 * shadow is a parallelogram from the tile's edge swept along the light vector.
 */
// scheme-mode: semantic — bg + tile color from fg pool, shadow = darkened tile
export const longShadowTiles: PatternGenerator = {
  name: 'long-shadow-tiles',
  displayName: 'Long Shadow Tiles',
  description: 'Flat tiles casting hard 45-degree long shadows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const shadowLen = getParam(options, paramDefs, 'shadowLen');
    const tileFrac = getParam(options, paramDefs, 'tileFrac');
    const shadowDark = getParam(options, paramDefs, 'shadowDark');

    const cell = Math.max(width, height) / gridDivisions;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const size = cell * tileFrac;
    const sweep = cell * shadowLen;

    const colors: string[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const line: string[] = [];
      for (let col = 0; col < cols + 4; col++) {
        line.push(rotatedFg[Math.floor(rand() * rotatedFg.length)]);
      }
      colors.push(line);
    }

    // Back-to-front diagonal order: a cell's shadow sweeps toward +x/+y, so
    // cells with smaller (row+col) are "behind". Iterating by ascending
    // (row+col) draws the body+shadow of farther tiles first.
    const maxDiag = rows + cols;
    for (let d = -4; d < maxDiag; d++) {
      for (let row = -2; row < rows; row++) {
        const col = d - row;
        if (col < -2 || col >= cols) continue;

        const x = col * cell + ox + (cell - size) / 2;
        const y = row * cell + oy + (cell - size) / 2;
        if (x < -cell - sweep || x > width + cell || y < -cell - sweep || y > height + cell) continue;

        const color = colors[(row + 2) % colors.length][(col + 2) % colors[0].length];

        // Long shadow parallelogram (top-left + bottom-right corners swept).
        ctx.fillStyle = withAlpha(darken(color, shadowDark), 0.55);
        ctx.beginPath();
        ctx.moveTo(x + size, y);
        ctx.lineTo(x + size + sweep, y + sweep);
        ctx.lineTo(x + sweep, y + size + sweep);
        ctx.lineTo(x, y + size);
        ctx.lineTo(x + size, y + size);
        ctx.closePath();
        ctx.fill();

        // Tile body
        ctx.fillStyle = color;
        ctx.fillRect(x, y, size, size);
      }
    }
  },
};
