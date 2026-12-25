import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    // Probability that a given cell wall segment is drawn (maze density).
    key: 'wallDensity',
    label: 'Wall Density',
    type: 'slider',
    min: 0.2,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.65,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Celtic maze border — rectilinear interlocking maze walls in the manner of the
 * panelled labyrinth borders of insular gospel pages. A seeded wall map draws
 * horizontal and vertical wall stubs between grid nodes, producing a continuous
 * winding-corridor field. Pre-pass wall grid is bounded by cols*rows.
 */
// scheme-mode: semantic — bg + maze walls from fg pool
export const celticMazeBorder: PatternGenerator = {
  name: 'celtic-maze-border',
  displayName: 'Celtic Maze Border',
  description: 'Rectilinear interlocking maze-wall labyrinth field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const wallDensity = getParam(options, paramDefs, 'wallDensity');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Unconditional rand: primary wall color.
    const wallColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const accentColor = fgColors[(Math.floor(rand() * fgColors.length) + 1) % fgColors.length];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;

    // Iteration is bounded by cols*rows (≤ width*height since cell ≥ ~1px).
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          // Still consume draws to keep PRNG stable across pan/extent.
          rand();
          rand();
          continue;
        }

        const hWall = rand();
        const vWall = rand();
        const useAccent = ((row + col) & 1) === 0;
        ctx.strokeStyle = useAccent ? accentColor : wallColor;

        // Right wall stub.
        if (hWall < wallDensity) {
          ctx.beginPath();
          ctx.moveTo(x + cell, y);
          ctx.lineTo(x + cell, y + cell);
          ctx.stroke();
        }
        // Bottom wall stub.
        if (vWall < wallDensity) {
          ctx.beginPath();
          ctx.moveTo(x, y + cell);
          ctx.lineTo(x + cell, y + cell);
          ctx.stroke();
        }

        // Node dot anchoring the corridor corners.
        ctx.fillStyle = withAlpha(wallColor, 0.5);
        ctx.beginPath();
        ctx.arc(x, y, lineWidth * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
