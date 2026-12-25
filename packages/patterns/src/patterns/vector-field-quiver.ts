import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 6, max: 30, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'arrowLength', label: 'Arrow Length', min: 0.3, max: 1.1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'headSize', label: 'Arrow Head', min: 0.1, max: 0.5, step: 0.05, defaultValue: 0.28 },
  { type: 'slider', key: 'shaftWidth', label: 'Shaft Width', min: 0.5, max: 3, step: 0.25, defaultValue: 1 },
  granularityParam(),
];

/**
 * Vector Field Quiver — a quiver plot of arrows sampling a noise-derived vector field.
 *
 * Each grid node draws an arrow whose direction follows a smooth angle field and whose
 * length is modulated by the local field magnitude — the classic physics quiver plot.
 */
// scheme-mode: semantic — bg + quiver arrows from fg pool
export const vectorFieldQuiver: PatternGenerator = {
  name: 'vector-field-quiver',
  displayName: 'Vector Field Quiver',
  description: 'Quiver plot of arrows tracing a smooth vector field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const magNoise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const arrowLength = getParam(options, paramDefs, 'arrowLength');
    const headSize = getParam(options, paramDefs, 'headSize');
    const shaftWidth = getParam(options, paramDefs, 'shaftWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const fieldScale = 0.4 / Math.max(1, gridDivisions / 16);
    ctx.lineCap = 'round';
    ctx.lineWidth = shaftWidth;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          rand();
          continue;
        }
        const angle = noise(col * fieldScale, row * fieldScale) * Math.PI * 2;
        const mag = magNoise(col * fieldScale + 11, row * fieldScale + 7) * 0.5 + 0.5;
        const len = cell * arrowLength * (0.4 + mag * 0.6);

        const idx = Math.floor(rand() * fgColors.length);
        const color = fgColors[idx];
        ctx.strokeStyle = withAlpha(color, 0.9);

        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        const sx = cx - (dx * len) / 2;
        const sy = cy - (dy * len) / 2;
        const ex = cx + (dx * len) / 2;
        const ey = cy + (dy * len) / 2;

        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // arrow head
        const hl = len * headSize;
        const ha = Math.PI * 0.82;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex + Math.cos(angle + ha) * hl, ey + Math.sin(angle + ha) * hl);
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex + Math.cos(angle - ha) * hl, ey + Math.sin(angle - ha) * hl);
        ctx.stroke();
      }
    }
  },
};
