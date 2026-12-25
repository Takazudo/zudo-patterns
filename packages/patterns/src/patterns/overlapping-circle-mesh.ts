import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spacing',
    label: 'Spacing',
    min: 16,
    max: 80,
    step: 2,
    defaultValue: 36,
  },
  {
    type: 'slider',
    key: 'radiusScale',
    label: 'Radius Scale',
    min: 0.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 1.0,
  },
  {
    type: 'slider',
    key: 'strokeAlpha',
    label: 'Stroke Alpha',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Overlapping circle mesh — a regular grid of circle outlines large enough that
 * adjacent circles overlap, producing a woven flower-of-life style mesh of
 * intersecting rings.
 */
// scheme-mode: semantic — bg + circle stroke colors from fg pool
export const overlappingCircleMesh: PatternGenerator = {
  name: 'overlapping-circle-mesh',
  displayName: 'Overlapping Circle Mesh',
  description: 'Grid of overlapping circle outlines forming an interwoven ring mesh',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const radiusScale = getParam(options, paramDefs, 'radiusScale');
    const strokeAlpha = getParam(options, paramDefs, 'strokeAlpha');

    const radius = spacing * radiusScale;
    ctx.lineWidth = Math.max(1, spacing * 0.06);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing;
        const cy = row * spacing;

        const colorPick = Math.floor(rand() * fgColors.length);

        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) {
          continue;
        }

        ctx.strokeStyle = withAlpha(fgColors[colorPick % fgColors.length], strokeAlpha);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
