import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'triSize',
    label: 'Triangle Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 60,
    step: 1,
    defaultValue: 20,
  },
  {
    key: 'density',
    label: 'Density',
    // Floor kept well above 0 so a seed-randomized low value can't render a
    // near-empty field at large triSize (visual smoke pgen#2314: seed 42 produced
    // only ~3 triangles at min 0.1 + max triSize).
    type: 'slider',
    min: 0.4,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    // Scatter-grid cell size as a factor of triSize (controls spacing/overlap density)
    key: 'spacingFactor',
    label: 'Spacing Factor',
    type: 'slider',
    min: 1.0,
    max: 3.0,
    step: 0.1,
    defaultValue: 1.8,
    advanced: true,
  },
  {
    // Size variation spread: triangles are sized triSize * (sizeMin + rand() * sizeSpread);
    // sizeSpread=0.7 with sizeMin=0.5 gives range 0.5..1.2 of triSize
    key: 'sizeSpread',
    label: 'Size Spread',
    type: 'slider',
    min: 0,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
];

/**
 * Scattered small triangles — randomly placed and rotated triangles distributed
 * across the canvas at varying sizes and orientations.
 */
// scheme-mode: semantic
export const trianglesScattered: PatternGenerator = {
  name: 'triangles-scattered',
  displayName: 'Triangles Scattered',
  description: 'Randomly placed and rotated small triangles scattered across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const triSize = getParam(options, paramDefs, 'triSize');
    const density = getParam(options, paramDefs, 'density');
    const spacingFactor = getParam(options, paramDefs, 'spacingFactor');
    const sizeSpread = getParam(options, paramDefs, 'sizeSpread');

    // Size minimum: with default sizeSpread=0.7, range is 0.5..1.2x of triSize
    const sizeMin = 0.5;

    // Grid-based scatter. Cap the cell to a fraction of the canvas so a
    // seed-randomized large triSize can't make the grid too sparse to land a
    // triangle on a small canvas (visual smoke pgen#2314: blank at 64×64 when
    // triSize≈max). Guarantees ≥~3 cells per axis at any size.
    const cellSize = Math.min(triSize * spacingFactor, Math.max(width, height) / 3.5);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Skip some cells for density control
        if (rand() > density) continue;

        // Random position within cell
        const cx = (col + rand()) * cellSize;
        const cy = (row + rand()) * cellSize;

        // Skip if offscreen
        if (cx < -triSize * 2 || cx > width + triSize * 2) continue;
        if (cy < -triSize * 2 || cy > height + triSize * 2) continue;

        const angle = rand() * Math.PI * 2;
        const size = triSize * (sizeMin + rand() * sizeSpread);
        const colorIdx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[colorIdx];

        // Draw rotated equilateral triangle
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.beginPath();
        const h = size * (Math.sqrt(3) / 2);
        ctx.moveTo(0, -h * 2 / 3);
        ctx.lineTo(size / 2, h / 3);
        ctx.lineTo(-size / 2, h / 3);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  },
};
