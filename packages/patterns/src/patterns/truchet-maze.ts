import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileDivisions', label: 'Tile Divisions', min: 6, max: 32, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 10, step: 0.5, defaultValue: 3 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Truchet maze — each square tile draws one of two diagonal connectors (the
 * classic Truchet tile: either two quarter-arcs joining opposite corners, or
 * the mirrored orientation). Random per-tile orientation makes the arcs link
 * into continuous winding paths — a maze illusion. Granularity sizes the tile.
 */
// scheme-mode: semantic — bg as floor, one fg color strokes the Truchet arcs
export const truchetMaze: PatternGenerator = {
  name: 'truchet-maze',
  displayName: 'Truchet Maze',
  description: 'Truchet diagonal-arc tiles forming a winding maze illusion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.max(4, Math.round(getParam(options, paramDefs, 'tileDivisions')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const tile = (Math.min(width, height) / divisions) / granularity;
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const radius = tile / 2;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    ctx.strokeStyle = fgColors[colorOffset % fgColors.length];
    ctx.lineWidth = Math.max(1, lineWidth);
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tile + ox;
        const y = row * tile + oy;
        const onCanvas = x >= -tile && x <= width + tile && y >= -tile && y <= height + tile;
        const flip = rand() < 0.5;
        if (!onCanvas) continue;

        ctx.beginPath();
        if (flip) {
          // Quarter arc at top-left corner + quarter arc at bottom-right corner.
          ctx.arc(x, y, radius, 0, Math.PI / 2);
          ctx.moveTo(x + tile - radius, y + tile);
          ctx.arc(x + tile, y + tile, radius, Math.PI, Math.PI * 1.5);
        } else {
          // Quarter arc at top-right + quarter arc at bottom-left.
          ctx.arc(x + tile, y, radius, Math.PI / 2, Math.PI);
          ctx.moveTo(x, y + tile - radius);
          ctx.arc(x, y + tile, radius, Math.PI * 1.5, Math.PI * 2);
        }
        ctx.stroke();
      }
    }
  },
};
