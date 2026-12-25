import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 10,
    max: 80,
    step: 1,
    defaultValue: 36,
  },
  {
    key: 'overlap',
    label: 'Overlap Amount',
    type: 'slider',
    min: 0.15,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  {
    key: 'curvature',
    label: 'Tile Curvature',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
  // [hardcoded-const] Tile aspect ratio was fixed at 1.2 (height = 1.2 × width).
  // Exposed as a slider to control the squareness of the fish-scale tiles.
  {
    key: 'tileAspect',
    label: 'Tile Aspect',
    type: 'slider',
    min: 0.8,
    max: 2.0,
    step: 0.05,
    defaultValue: 1.2,
    advanced: true,
  },
  // [hardcoded-const] Outline stroke width factor was fixed at 0.04 of tile width.
  // Exposed to control how prominent the tile edge outlines appear.
  {
    key: 'outlineWidth',
    label: 'Outline Width',
    type: 'slider',
    min: 0,
    max: 0.15,
    step: 0.005,
    defaultValue: 0.04,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which three palette colors become the tile fill colors.
  colorOffsetParam(),
];

/**
 * Roof Tiles — overlapping fish-scale / imbricated tiles with curved bottom edges.
 * Each tile is a rounded rectangle with a curved lower edge, overlapping rows to
 * simulate rooftop tiling. Distinct visual from all other patterns in this batch.
 */
// scheme-mode: semantic
export const roofTiles: PatternGenerator = {
  name: 'roof-tiles',
  displayName: 'Roof Tiles',
  description: 'Overlapping fish-scale roof tiles with curved edges and imbricated rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const overlap = getParam(options, paramDefs, 'overlap');
    const curvature = getParam(options, paramDefs, 'curvature');
    const tileAspect = getParam(options, paramDefs, 'tileAspect');
    const outlineWidth = getParam(options, paramDefs, 'outlineWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const tileW = Math.max(8, tileSize);
    const tileH = tileW * tileAspect;
    const rowHeight = tileH * (1 - overlap);

    const color1 = fgColors[wrapIndex(colorOffset, fgColors.length)];
    const color2 = fgColors[wrapIndex(colorOffset + 1, fgColors.length)];
    const color3 = fgColors[wrapIndex(colorOffset + 2, fgColors.length)];

    const cols = Math.ceil(width / tileW) + 4;
    const rows = Math.ceil(height / rowHeight) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // tileW and rowHeight differ, so compute each axis offset independently.
    // Per-row half-tile horizontal offset is added on top of the centered base ox.
    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, rowHeight);

    // Consume rand() unconditionally — pre-generate per-tile choices
    const tileSeed: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) {
      tileSeed.push(rand());
    }

    // Draw rows from top to bottom so lower tiles overlap upper ones (roof shingling)
    for (let row = -2; row < rows; row++) {
      const ty = row * rowHeight + oy;
      // Offset every other row by half a tile width
      const offsetX = row % 2 === 0 ? 0 : tileW / 2;

      for (let col = -2; col < cols; col++) {
        const tx = col * tileW + offsetX + ox;

        if (tx > width + tileW || ty > height + tileH) continue;

        const idx = (row + 2) * (cols + 2) + (col + 2);
        const v = tileSeed[idx % tileSeed.length];

        // Pick fill color
        let fillColor: string;
        if (v > 0.7) fillColor = color3;
        else if (v > 0.35) fillColor = color1;
        else fillColor = color2;

        // Draw a fish-scale / imbricated tile shape
        // The tile is a rectangle with a curved bottom edge (arc)
        const curveDepth = tileH * curvature;
        const clipH = tileH - curveDepth;

        ctx.beginPath();
        // Top-left corner
        ctx.moveTo(tx, ty);
        // Top-right corner
        ctx.lineTo(tx + tileW, ty);
        // Right side down
        ctx.lineTo(tx + tileW, ty + clipH);
        // Curved bottom edge (arc from right to left)
        ctx.quadraticCurveTo(
          tx + tileW / 2,
          ty + tileH + curveDepth * 0.4,
          tx,
          ty + clipH,
        );
        ctx.closePath();

        ctx.fillStyle = fillColor;
        ctx.fill();

        // Stroke the outline for tile edge definition
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0, tileW * outlineWidth);
        if (ctx.lineWidth > 0) ctx.stroke();
      }
    }
  },
};
