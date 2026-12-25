import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Concentric triangle bands — each grid cell holds an up-pointing triangle
 * drawn as a set of nested outlines shrinking toward the centroid, giving a
 * target-like banded triangle. Each cell picks one fg color.
 */
// scheme-mode: semantic — bg + nested-triangle strokes from fg pool
export const concentricTriangleBands: PatternGenerator = {
  name: 'concentric-triangle-bands',
  displayName: 'Concentric Triangle Bands',
  description: 'Grid of up-pointing triangles drawn as nested concentric outlines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineWidth = Math.max(1, cell * 0.06);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.strokeStyle = fgColors[colorIndex % fgColors.length];

        for (let r = 0; r < ringCount; r++) {
          // Scale factor of this ring relative to the full cell triangle.
          const f = (ringCount - r) / ringCount;
          const half = cell * 0.45 * f;
          const top = cy - half;
          const bottom = cy + half;
          ctx.beginPath();
          ctx.moveTo(cx, top);
          ctx.lineTo(cx + half, bottom);
          ctx.lineTo(cx - half, bottom);
          ctx.closePath();
          ctx.stroke();
        }
      }
    }
  },
};
