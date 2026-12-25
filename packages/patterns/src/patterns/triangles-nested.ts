import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 20,
    max: 120,
    step: 1,
    defaultValue: 60,
  },
  {
    key: 'rings',
    label: 'Rings',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    // Starting offset into the fg palette for the deterministic color cycling
    key: 'colorStart',
    label: 'Color Offset',
    type: 'select',
    options: [0, 1, 2, 3, 4, 5, 6].map((v) => ({ value: v, label: `Offset ${v}` })),
    defaultValue: 0,
  },
  {
    // Outer triangle fill ratio of the cell (triSize = cellSize * t * fillRatio)
    key: 'fillRatio',
    label: 'Fill Ratio',
    type: 'slider',
    min: 0.5,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
];

/**
 * Concentric triangles per tile — each grid cell contains multiple nested triangles
 * drawn from outer to inner, each in a different foreground color.
 */
// scheme-mode: semantic
export const trianglesNested: PatternGenerator = {
  name: 'triangles-nested',
  displayName: 'Triangles Nested',
  description: 'Grid of tiles each containing concentric nested triangles in multiple foreground colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const numRings = Math.round(getParam(options, paramDefs, 'rings'));
    const colorStart = Math.floor(getParam(options, paramDefs, 'colorStart')) % fgColors.length;
    const fillRatio = getParam(options, paramDefs, 'fillRatio');

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox + cellSize / 2;
        const cy = row * cellSize + oy + cellSize / 2;

        // Draw rings from outer to inner
        for (let ring = 0; ring < numRings; ring++) {
          const t = (numRings - ring) / numRings;
          const triSize = cellSize * t * fillRatio;
          const h = triSize * (Math.sqrt(3) / 2);
          const colorIdx = (colorStart + ring + row + col) % fgColors.length;
          ctx.fillStyle = fgColors[(colorIdx + fgColors.length) % fgColors.length];

          ctx.beginPath();
          // Upward-pointing equilateral triangle centered at (cx, cy)
          ctx.moveTo(cx, cy - h * 2 / 3);
          ctx.lineTo(cx + triSize / 2, cy + h / 3);
          ctx.lineTo(cx - triSize / 2, cy + h / 3);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
