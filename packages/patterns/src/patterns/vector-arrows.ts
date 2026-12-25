import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridSize',
    label: 'Grid Resolution',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'arrowScale',
    label: 'Arrow Scale',
    min: 0.2,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.55,
  },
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
 * Vector Field Arrows — quiver plot of arrows oriented by a noise vector field.
 * Each grid node gets a little arrowhead tilted and scaled to the underlying field.
 */
// scheme-mode: minimal-2
export const vectorArrows: PatternGenerator = {
  name: 'vector-arrows',
  displayName: 'Vector Field Arrows',
  description: 'A quiver plot of little arrows on a grid, each tilted and scaled to a smooth underlying field, mapping direction and strength across the whole plane.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const noise = createNoise2D(rand);
    const offsetX = rand() * 300;
    const offsetY = rand() * 300;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridSize = getParam(options, paramDefs, 'gridSize') / granularity;
    const arrowScale = getParam(options, paramDefs, 'arrowScale');
    // Granularity folds into the noise frequency (was 0.006 * granularity at a
    // top-left-rooted grid-center coord). Route the noise SAMPLE coord through
    // centeredCoord so the field zoom anchors at the canvas center (the arrow
    // grid placement below is separate). baseScale = 0.006 * minDim so
    // (cx/minDim)*baseScale === cx*0.006 at g=1.
    const minDim = Math.min(width, height);
    const baseNoiseScale = 0.006 * minDim;

    const color = fgColors[0];
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(0.5, gridSize * 0.06);

    const halfArrow = gridSize * arrowScale * 0.5;
    const cols = Math.ceil(width / gridSize) + 3;
    const rows = Math.ceil(height / gridSize) + 3;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = (col + 0.5) * gridSize;
        const cy = (row + 0.5) * gridSize;

        if (cx < -gridSize || cx > width + gridSize ||
            cy < -gridSize || cy > height + gridSize) continue;

        const { wx, wy } = centeredCoord(cx, cy, width, height, minDim, baseNoiseScale, granularity);
        const n = noise(wx + offsetX, wy + offsetY);
        const angle = n * Math.PI * 2;
        const strength = Math.abs(n) * 0.5 + 0.5; // 0.5..1.0

        const len = halfArrow * strength;
        const headLen = len * 0.35;
        const headAngle = Math.PI / 6; // 30 deg

        const dx = Math.cos(angle);
        const dy = Math.sin(angle);

        const x1 = cx - dx * len;
        const y1 = cy - dy * len;
        const x2 = cx + dx * len;
        const y2 = cy + dy * len;

        // Shaft
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        // Arrowhead
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(
          x2 - headLen * Math.cos(angle - headAngle),
          y2 - headLen * Math.sin(angle - headAngle),
        );
        ctx.moveTo(x2, y2);
        ctx.lineTo(
          x2 - headLen * Math.cos(angle + headAngle),
          y2 - headLen * Math.sin(angle + headAngle),
        );
        ctx.stroke();
      }
    }
  },
};
