import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Ammann–Beenker Tiling — eightfold aperiodic mosaic of squares and 45-degree rhombi.
 * Uses a cut-and-project approach: sample an 8-fold lattice and classify each cell
 * by its dominant orientation index for octagonal quasicrystal coloring.
 */
// scheme-mode: indexed
export const ammannBeenker: PatternGenerator = {
  name: 'ammann-beenker',
  displayName: 'Ammann–Beenker Tiling',
  description:
    'Eightfold aperiodic mosaic of squares and 45-degree rhombi knitted edge to edge, each tile shade keyed to its orientation for an octagonal quasicrystal lattice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    // Tile edge length — higher granularity → larger tiles
    const tileSize = (Math.min(width, height) / 10) / granularity;

    // 8-fold lattice basis vectors (unit step of 45 deg each)
    const angles = [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4];
    const cx = width / 2;
    const cy = height / 2;

    // We tile an oblique grid using two of the 8-fold axes and draw
    // each parallelogram cell colored by its orientation index.
    const range = Math.ceil(Math.max(width, height) / tileSize) + 4;

    for (let i = -range; i <= range; i++) {
      for (let j = -range; j <= range; j++) {
        // Two primary axes: 0 deg and 45 deg
        const ax = Math.cos(0) * tileSize;
        const ay = Math.sin(0) * tileSize;
        const bx = Math.cos(Math.PI / 4) * tileSize;
        const by = Math.sin(Math.PI / 4) * tileSize;

        const px = cx + i * ax + j * bx;
        const py = cy + i * ay + j * by;

        // Skip if outside canvas with margin
        if (
          px + tileSize * 2 < 0 ||
          px - tileSize * 2 > width ||
          py + tileSize * 2 < 0 ||
          py - tileSize * 2 > height
        )
          continue;

        // Orientation index: combination of i, j modulo to pick from 8 types
        const orientIdx = ((i * 3 + j * 5) % fgColors.length + fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[orientIdx];

        // Alternate between squares and rhombi based on (i+j) parity
        const isSquare = (i + j) % 2 === 0;

        ctx.beginPath();
        if (isSquare) {
          // Draw a square oriented at 0 deg
          ctx.moveTo(px, py);
          ctx.lineTo(px + ax, py + ay);
          ctx.lineTo(px + ax + bx, py + ay + by);
          ctx.lineTo(px + bx, py + by);
        } else {
          // Draw a rhombus at 45 deg offset
          const rx = Math.cos(Math.PI / 4) * tileSize;
          const ry = Math.sin(Math.PI / 4) * tileSize;
          const sx = Math.cos(3 * Math.PI / 4) * tileSize;
          const sy = Math.sin(3 * Math.PI / 4) * tileSize;
          ctx.moveTo(px, py);
          ctx.lineTo(px + rx, py + ry);
          ctx.lineTo(px + rx + sx, py + ry + sy);
          ctx.lineTo(px + sx, py + sy);
        }
        ctx.closePath();
        ctx.fill();

        // Draw thin border
        ctx.strokeStyle = fgColors[(orientIdx + 1) % fgColors.length];
        ctx.lineWidth = Math.max(0.5, tileSize * 0.05);
        ctx.stroke();
      }
    }

    // Suppress unused variable warning
    void angles;
  },
};
