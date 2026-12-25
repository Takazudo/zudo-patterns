import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 24,
    max: 90,
    step: 1,
    defaultValue: 46,
  },
  {
    key: 'lineWidthRatio',
    label: 'Line Width',
    type: 'slider',
    min: 0.02,
    max: 0.12,
    step: 0.01,
    defaultValue: 0.06,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Vesica Lens Circle Mesh — an overlapping circle grid where adjacent circles
 * intersect to form vesica-piscis lens shapes. Circles are placed at radius =
 * cell so neighbors overlap by half, creating the classic Flower-of-Life mesh.
 */
// scheme-mode: semantic — bg + circle strokes from fg pool
export const vesicaLensCircleMesh: PatternGenerator = {
  name: 'vesica-lens-circle-mesh',
  displayName: 'Vesica Lens Circle Mesh',
  description: 'Overlapping circle grid forming vesica-piscis lens intersections',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const lineWidthRatio = getParam(options, paramDefs, 'lineWidthRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    // Circles centered on grid nodes, radius = cell so each pair overlaps.
    const radius = cell;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineWidth = Math.max(1, radius * lineWidthRatio);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell;
        const cy = row * cell;
        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) continue;

        const offset = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        ctx.strokeStyle = fgColors[offset % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
