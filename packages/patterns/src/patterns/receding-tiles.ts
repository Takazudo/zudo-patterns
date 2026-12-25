import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (B-type): scales tile count per row about the canvas center.
  {
    key: 'granularity',
    label: 'Granularity',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  // Vertical horizon position as a fraction of canvas height; rows recede up to it.
  {
    key: 'horizon',
    label: 'Horizon',
    type: 'slider',
    min: 0.05,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Number of receding tile rows from horizon to foreground.
  {
    key: 'rowCount',
    label: 'Depth Rows',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  // Foreshorten strength — near rows tall, far rows compressed.
  {
    key: 'foreshorten',
    label: 'Foreshorten',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 2.6,
  },
  // Base tile count across each row at the near edge.
  {
    key: 'tilesPerRow',
    label: 'Tiles Per Row',
    type: 'slider',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  // Gap between tiles as a fraction of the tile slot — sells separated tiles.
  {
    key: 'gap',
    label: 'Tile Gap',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.14,
    advanced: true,
  },
];

/**
 * Receding Tiles — discrete rows of rectangular tiles laid on a ground plane
 * receding toward the horizon. Each row shrinks (height + tile width) going
 * "back": near rows are tall full-width tiles, far rows compress into a thin
 * band of tiny tiles just under the horizon. Tiles keep a constant gap so the
 * grout lines also converge. Drawn far-to-near for correct overlap.
 */
// scheme-mode: semantic — bg sky + per-tile fg colors, depth-shaded by row
export const recedingTiles: PatternGenerator = {
  name: 'receding-tiles',
  displayName: 'Receding Tiles',
  description: 'Rows of rectangular tiles shrinking toward the horizon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const horizonFrac = getParam(options, paramDefs, 'horizon');
    const rowCount = Math.max(2, Math.round(getParam(options, paramDefs, 'rowCount')));
    const foreshorten = getParam(options, paramDefs, 'foreshorten');
    const baseTiles = Math.max(2, Math.round(getParam(options, paramDefs, 'tilesPerRow')));
    const gap = getParam(options, paramDefs, 'gap');

    // Granularity scales tile-per-row count; floor is centered on the canvas
    // mid-X so growth is symmetric about center, not anchored at a corner.
    const tilesPerRow = Math.max(2, Math.round(baseTiles * granularity));

    const horizonY = height * horizonFrac;
    const floorDepth = height - horizonY;
    const centerX = width / 2;

    const rowY = (i: number): number => {
      const t = i / rowCount;
      return horizonY + Math.pow(t, foreshorten) * floorDepth;
    };

    // Horizon line to anchor the plane.
    ctx.fillStyle = darken(fgColors[0 % fgColors.length], 0.35);
    ctx.fillRect(0, Math.max(0, horizonY - 1), width, 2);

    // Pre-roll a per-tile color grid (deterministic, row-major) — consume rand()
    // unconditionally so the PRNG sequence is stable regardless of params.
    const tileColor: string[][] = [];
    for (let row = 0; row < rowCount; row++) {
      const r: string[] = [];
      for (let col = 0; col < tilesPerRow; col++) {
        r.push(fgColors[Math.floor(rand() * fgColors.length)]);
      }
      tileColor.push(r);
    }

    // Draw far-to-near.
    for (let row = 0; row < rowCount; row++) {
      const yTop = rowY(row);
      const yBot = rowY(row + 1);
      const rowH = yBot - yTop;
      if (rowH <= 0) continue;

      // Row screen width shrinks toward the horizon (linear convergence to a
      // narrow far band so the whole plane reads as receding).
      const depth = (yBot - horizonY) / floorDepth; // 0 far .. 1 near
      const rowWidth = width * (0.18 + 0.82 * depth);
      const left = centerX - rowWidth / 2;
      const slot = rowWidth / tilesPerRow;

      const tileH = rowH * (1 - gap);
      const tileW = slot * (1 - gap);
      const padX = (slot - tileW) / 2;
      const padY = (rowH - tileH) / 2;

      const depthLight = depth * 0.25;

      for (let col = 0; col < tilesPerRow; col++) {
        const x = left + col * slot + padX;
        ctx.fillStyle = lighten(tileColor[row][col], depthLight);
        ctx.fillRect(x, yTop + padY, Math.max(0.5, tileW), Math.max(0.5, tileH));
      }
    }
  },
};
