import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'fluteSteps',
    label: 'Shading Steps',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'depth',
    label: 'Concave Depth',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  colorOffsetParam(),
];

/**
 * Fluted Columns — vertical fluting where each column is shaded with a concave
 * (rounded) gradient: dark at the seams, bright in the center, simulating the
 * grooves of a classical fluted column. Shading is quantized into vertical bands.
 */
// scheme-mode: semantic
export const flutedColumns: PatternGenerator = {
  name: 'fluted-columns',
  displayName: 'Fluted Columns',
  description: 'Rows of tall vertical grooves with soft curved shading, like the carved fluting on classical stone columns',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const fluteSteps = Math.round(getParam(options, paramDefs, 'fluteSteps'));
    const depth = getParam(options, paramDefs, 'depth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const colWidth = 36 / g;
    const colCount = Math.ceil(width / colWidth) + 4;
    const subWidth = colWidth / fluteSteps;

    // Anchor column grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, colWidth);

    for (let c = -2; c < colCount; c++) {
      const idx = wrapIndex(c + colorOffset, fgColors.length);
      const base = fgColors[idx];
      // Consume rand unconditionally; slight per-column tone shift.
      const tone = rand() * 0.1;
      const x0 = c * colWidth + ox;

      for (let s = 0; s < fluteSteps; s++) {
        // u in [0,1] across the column; concave => bright at center (u=0.5).
        const u = (s + 0.5) / fluteSteps;
        // Concave profile: 1 at center, 0 at edges.
        const profile = Math.sin(u * Math.PI);
        // Map profile -> shade: edges darken, center lightens.
        let color: string;
        if (profile >= 0.5) {
          color = lighten(base, (profile - 0.5) * 2 * depth * 0.6 + tone);
        } else {
          color = darken(base, 1 - (0.5 - profile) * 2 * depth);
        }
        ctx.fillStyle = color;
        ctx.fillRect(x0 + s * subWidth, 0, subWidth + 1, height);
      }
    }
  },
};
