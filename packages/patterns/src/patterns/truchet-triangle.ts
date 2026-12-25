import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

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
 * Truchet Triangle Maze — Triangular Truchet tiles each carrying two of three
 * possible edge-chords, the random orientations linking into a maze of
 * zigzagging connected paths.
 */
// scheme-mode: minimal-2
export const truchetTriangle: PatternGenerator = {
  name: 'truchet-triangle',
  displayName: 'Truchet Triangle Maze',
  description: 'Triangular Truchet tiles each carrying two of three possible edge-chords, the random orientations linking into a maze of zigzagging connected paths.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = (Math.min(width, height) / 12) / granularity;
    const lineColor = fgColors[0];

    // Equilateral triangle grid (row-based isometric)
    // Each tile row has two triangle orientations: up and down
    const triH = tileSize * (Math.sqrt(3) / 2);
    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / triH) + 4;

    const { ox } = centeredGridOrigin(width, height, tileSize);
    const { oy } = centeredGridOrigin(width, height, triH);

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.max(1, tileSize * 0.08);
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * tileSize - (row % 2 === 0 ? 0 : tileSize / 2) + ox;
        const baseY = row * triH + oy;

        // Skip offscreen
        if (
          baseX + tileSize < 0 || baseX - tileSize > width ||
          baseY + triH < 0 || baseY - triH > height
        ) continue;

        // Each column in a row has alternating up/down triangles
        // We draw both up and down triangles per grid cell
        // Up triangle: apex at top, base at bottom
        // Down triangle: apex at bottom, base at top
        // For a triangular Truchet tile, pick which two of the 3 midpoints to connect

        // Up triangle vertices
        const upX0 = baseX;
        const upY0 = baseY + triH;
        const upX1 = baseX + tileSize;
        const upY1 = baseY + triH;
        const upX2 = baseX + tileSize / 2;
        const upY2 = baseY;

        // Three possible chords: 0-1 (base), 0-2 (left), 1-2 (right)
        // Three possible Truchet orientations — pick one randomly
        const upChoice = Math.floor(rand() * 3);
        // Consume an extra rand for unconditional behavior
        const _unused = rand();

        ctx.beginPath();
        if (upChoice === 0) {
          // Connect midpoint of edge 0-2 to midpoint of edge 1-2
          ctx.moveTo((upX0 + upX2) / 2, (upY0 + upY2) / 2);
          ctx.lineTo((upX1 + upX2) / 2, (upY1 + upY2) / 2);
        } else if (upChoice === 1) {
          // Connect midpoint of edge 0-1 to midpoint of edge 1-2
          ctx.moveTo((upX0 + upX1) / 2, (upY0 + upY1) / 2);
          ctx.lineTo((upX1 + upX2) / 2, (upY1 + upY2) / 2);
        } else {
          // Connect midpoint of edge 0-1 to midpoint of edge 0-2
          ctx.moveTo((upX0 + upX1) / 2, (upY0 + upY1) / 2);
          ctx.lineTo((upX0 + upX2) / 2, (upY0 + upY2) / 2);
        }
        ctx.stroke();

        // Down triangle (inverted, sharing the base with the up triangle above)
        const dnX0 = baseX + tileSize;
        const dnY0 = baseY + triH;
        const dnX1 = baseX;
        const dnY1 = baseY + triH;
        const dnX2 = baseX + tileSize / 2;
        const dnY2 = baseY + triH * 2;

        const dnChoice = Math.floor(rand() * 3);
        const _unused2 = rand();

        ctx.beginPath();
        if (dnChoice === 0) {
          ctx.moveTo((dnX0 + dnX2) / 2, (dnY0 + dnY2) / 2);
          ctx.lineTo((dnX1 + dnX2) / 2, (dnY1 + dnY2) / 2);
        } else if (dnChoice === 1) {
          ctx.moveTo((dnX0 + dnX1) / 2, (dnY0 + dnY1) / 2);
          ctx.lineTo((dnX1 + dnX2) / 2, (dnY1 + dnY2) / 2);
        } else {
          ctx.moveTo((dnX0 + dnX1) / 2, (dnY0 + dnY1) / 2);
          ctx.lineTo((dnX0 + dnX2) / 2, (dnY0 + dnY2) / 2);
        }
        ctx.stroke();
      }
    }
  },
};
