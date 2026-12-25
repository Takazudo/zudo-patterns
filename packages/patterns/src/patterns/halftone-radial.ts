import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    key: 'maxRadiusRatio',
    label: 'Max Dot Ratio',
    type: 'slider',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Halftone Radial — halftone dot grid whose radius grows with distance
 * from the canvas center, producing a radial gradient of dot size.
 */
// scheme-mode: semantic
export const halftoneRadial: PatternGenerator = {
  name: 'halftone-radial',
  displayName: 'Halftone Radial',
  description: 'Halftone dots whose radius grows with distance from center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const maxRadiusRatio = getParam(options, paramDefs, 'maxRadiusRatio');
    const cell = baseCell / granularity;

    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    const cx0 = width / 2;
    const cy0 = height / 2;
    const maxDist = Math.sqrt(cx0 * cx0 + cy0 * cy0) || 1;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const dotColor = fgColors[colorOffset % fgColors.length];
    ctx.fillStyle = dotColor;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const dx = cx - cx0;
        const dy = cy - cy0;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const t = dist / maxDist;
        const radius = t * cell * maxRadiusRatio;
        if (radius <= 0.1) continue;

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
