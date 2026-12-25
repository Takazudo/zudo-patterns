import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // gridDivisions: B-type granularity control; granularity:true marks the oversample key. More divisions = smaller tiles.
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 3, max: 28, step: 1, defaultValue: 10, granularity: true },
  // maxOffset: ghost displacement (px) for the deepest tiles. (pgen#2904)
  { type: 'slider', key: 'maxOffset', label: 'Max Ghost Offset', min: 1, max: 20, step: 0.5, defaultValue: 9 },
  // tileGap: gap fraction between tile and cell edge.
  { type: 'slider', key: 'tileGap', label: 'Tile Gap', min: 0, max: 0.4, step: 0.02, defaultValue: 0.12, advanced: true },
  // ghostAlpha: opacity of the offset ghost duplicate.
  { type: 'slider', key: 'ghostAlpha', label: 'Ghost Alpha', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
];

/**
 * Ghosted Offset Tiles — a grid of square tiles, each accompanied by a ghost
 * duplicate offset diagonally by a per-tile depth. Deeper tiles cast their ghost
 * further (offset = depth × maxOffset), so the field reads as tiles floating at
 * different heights. The ghost (blended via withAlpha) is drawn first, the crisp
 * tile last, so the displacement is the depth cue.
 */
// scheme-mode: semantic — bg + per-tile ghost + crisp colors from fg pool
export const ghostedOffsetTiles: PatternGenerator = {
  name: 'ghosted-offset-tiles',
  displayName: 'Ghosted Offset Tiles',
  description: 'Tiles each with a palette-offset ghost duplicate displaced by depth, floating at varied heights',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const maxOffset = getParam(options, paramDefs, 'maxOffset');
    const tileGap = getParam(options, paramDefs, 'tileGap');
    const ghostAlpha = getParam(options, paramDefs, 'ghostAlpha');

    const cell = Math.max(width, height) / gridDivisions;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const inset = cell * tileGap;
    const tileSize = cell - inset * 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        // Per-tile depth + color index (always consume rand() unconditionally).
        const depth = rand();
        const colorPick = rand();
        if (x < -cell - maxOffset || x > width + maxOffset || y < -cell - maxOffset || y > height + maxOffset) continue;

        const off = depth * maxOffset;
        const ghostColor = fgColors[Math.floor(colorPick * fgColors.length) % fgColors.length];
        const crispColor = fgColors[(Math.floor(colorPick * fgColors.length) + 1) % fgColors.length];

        const tx = x + inset;
        const ty = y + inset;
        // Ghost duplicate offset diagonally (back), then crisp tile on top (front).
        ctx.fillStyle = withAlpha(ghostColor, ghostAlpha);
        ctx.fillRect(tx + off, ty + off, tileSize, tileSize);
        ctx.fillStyle = crispColor;
        ctx.fillRect(tx, ty, tileSize, tileSize);
      }
    }
  },
};
