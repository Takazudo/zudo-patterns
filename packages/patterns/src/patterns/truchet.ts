import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 6, max: 24, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.05, max: 0.35, step: 0.01, defaultValue: 0.15 },
  { type: 'slider', key: 'overlayAlpha', label: 'Overlay Alpha', min: 0, max: 0.8, step: 0.05, defaultValue: 0.3 },
  { type: 'slider', key: 'overlayDensity', label: 'Overlay Density', min: 0, max: 1, step: 0.05, defaultValue: 0.3 },
  // numColors: how many arc colors to use, drawn once per render (formerly 2 + floor(rand()*2)). (pgen#2462)
  { type: 'slider', key: 'numColors', label: 'Arc Color Count', min: 2, max: 7, step: 1, defaultValue: 2 },
  // overlayScale: overlay tile size as a fraction of the main tile size (formerly hardcoded 0.5). (pgen#2462)
  { type: 'slider', key: 'overlayScale', label: 'Overlay Scale', min: 0.25, max: 0.75, step: 0.05, defaultValue: 0.5, advanced: true },
  // overlayShadowDarken: shadow arc darken factor (formerly hardcoded 0.7). (pgen#2462)
  { type: 'slider', key: 'overlayShadowDarken', label: 'Shadow Darken', min: 0, max: 1, step: 0.05, defaultValue: 0.7, advanced: true },
];

/**
 * Truchet pattern — Quarter-circle arc tiles in a square grid, randomly oriented per cell.
 * Creates flowing organic curves that connect across tile boundaries.
 * Multi-scale variant adds smaller tiles for extra complexity.
 */
// scheme-mode: semantic — bg + truchet tile colors from fg pool
export const truchet: PatternGenerator = {
  name: 'truchet',
  displayName: 'Truchet',
  description: 'Quarter-circle arc tiles creating flowing organic curves',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const tileSize = Math.max(width, height) / gridDivisions;

    // numColors drawn once per render from the exposed param (formerly 2 + floor(rand()*2)).
    // randomizeDefaults already consumed one rand() for numColors (seedRandomize:true).
    const numColors = Math.max(2, Math.min(7, Math.round(getParam(options, paramDefs, 'numColors'))));
    const shuffled = shuffleArray(fgColors, rand);
    const arcColors = shuffled.slice(0, numColors);

    const cols = Math.ceil(width / tileSize) + 2;
    const rows = Math.ceil(height / tileSize) + 2;

    // Center the grid origin so granularity scales about the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    // Line width proportional to tile size
    const lineWidthFactor = getParam(options, paramDefs, 'lineWidth');
    const lineWidth = tileSize * lineWidthFactor;

    const overlayShadowDarken = getParam(options, paramDefs, 'overlayShadowDarken');

    // Draw main grid
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const x = col * tileSize + ox;
        const y = row * tileSize + oy;
        const orientation = rand() < 0.5;
        const colorIdx = Math.floor(rand() * arcColors.length);
        const color = arcColors[colorIdx];

        drawTruchetTile(ctx, x, y, tileSize, orientation, color, lineWidth, overlayShadowDarken);
      }
    }

    // Multi-scale: overlay smaller tiles at random positions for complexity
    // overlayScale controls size fraction (formerly hardcoded 0.5). (pgen#2462)
    const overlayScale = getParam(options, paramDefs, 'overlayScale');
    const smallTileSize = tileSize * overlayScale;
    const smallLineWidth = smallTileSize * 0.12;
    const smallCols = Math.ceil(width / smallTileSize) + 2;
    const smallRows = Math.ceil(height / smallTileSize) + 2;
    const { ox: sox, oy: soy } = centeredGridOrigin(width, height, smallTileSize);

    const overlayAlpha = getParam(options, paramDefs, 'overlayAlpha');
    const overlayDensity = getParam(options, paramDefs, 'overlayDensity');
    ctx.globalAlpha = overlayAlpha;
    for (let row = -1; row < smallRows; row++) {
      for (let col = -1; col < smallCols; col++) {
        // Only draw some of the small tiles
        if (rand() < (1 - overlayDensity)) continue;
        const x = col * smallTileSize + sox;
        const y = row * smallTileSize + soy;
        const orientation = rand() < 0.5;
        const colorIdx = Math.floor(rand() * arcColors.length);
        const color = lighten(arcColors[colorIdx], 0.2);

        drawTruchetTile(ctx, x, y, smallTileSize, orientation, color, smallLineWidth, overlayShadowDarken);
      }
    }
    ctx.globalAlpha = 1;
  },
};

function drawTruchetTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  orientation: boolean,
  color: string,
  lineWidth: number,
  shadowDarken: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';

  const r = size / 2;

  if (orientation) {
    // Arc from top-left corner
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI / 2);
    ctx.stroke();

    // Arc from bottom-right corner
    ctx.beginPath();
    ctx.arc(x + size, y + size, r, Math.PI, Math.PI * 1.5);
    ctx.stroke();
  } else {
    // Arc from top-right corner
    ctx.beginPath();
    ctx.arc(x + size, y, r, Math.PI / 2, Math.PI);
    ctx.stroke();

    // Arc from bottom-left corner
    ctx.beginPath();
    ctx.arc(x, y + size, r, Math.PI * 1.5, Math.PI * 2);
    ctx.stroke();
  }

  // Subtle shadow arcs for depth; shadowDarken controls intensity (formerly hardcoded 0.7). (pgen#2462)
  ctx.strokeStyle = darken(color, shadowDarken);
  ctx.lineWidth = lineWidth * 0.3;

  if (orientation) {
    ctx.beginPath();
    ctx.arc(x, y, r + lineWidth * 0.5, 0, Math.PI / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + size, y + size, r + lineWidth * 0.5, Math.PI, Math.PI * 1.5);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(x + size, y, r + lineWidth * 0.5, Math.PI / 2, Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y + size, r + lineWidth * 0.5, Math.PI * 1.5, Math.PI * 2);
    ctx.stroke();
  }
}
