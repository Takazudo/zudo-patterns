import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 8,
    max: 64,
    step: 2,
    defaultValue: 24,
  },
  {
    key: 'rotationStep',
    label: 'Rotation Step',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): controls grid cell size.
  granularityParam(),
];

// scheme-mode: indexed
export const concreteArtGrid: PatternGenerator = {
  name: 'concrete-art-grid',
  displayName: 'Concrete Art Grid',
  description: 'A systematic grid where each cell rotates or recolors by a fixed mathematical progression, the cool programmatic geometry of Swiss Concrete Art.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellSize = getParam(options, paramDefs, 'cellSize');
    const rotationStep = Math.max(1, Math.round(getParam(options, paramDefs, 'rotationStep')));

    // Cell size shrinks with granularity (more cells = finer grid)
    const cell = Math.max(4, baseCellSize / granularity);

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    // Choose a motif shape deterministically (based on rand)
    const motifType = Math.floor(rand() * 3); // 0=square, 1=triangle, 2=circle-quarter

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Deterministic rotation: each cell rotates by (row+col)*step * PI/rotationStep
        const rotIndex = (row + col + rows + cols) % (rotationStep * 2);
        const angle = (rotIndex * Math.PI) / rotationStep;

        // Deterministic color: cycle through fgColors by (row+col) position
        const colorIdx = ((row + col) % fgColors.length + fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[colorIdx];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);

        const half = cell * 0.42;

        if (motifType === 0) {
          // Square motif
          ctx.fillRect(-half, -half, half * 2, half * 2);
        } else if (motifType === 1) {
          // Triangle motif
          ctx.beginPath();
          ctx.moveTo(0, -half);
          ctx.lineTo(half, half);
          ctx.lineTo(-half, half);
          ctx.closePath();
          ctx.fill();
        } else {
          // Quarter-circle motif
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, half, 0, Math.PI / 2);
          ctx.closePath();
          ctx.fill();
        }

        ctx.restore();
      }
    }
  },
};
