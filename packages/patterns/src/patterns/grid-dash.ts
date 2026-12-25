import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'dashLength',
    label: 'Dash Length',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    // hardcoded-const: line width (was literal 1px)
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1,
    advanced: true,
  },
  {
    // hardcoded-const: dash gap (was equal to dashLength). Default 0 is a sentinel
    // meaning "use dashLength" — preserves the old [dashLength, dashLength] behavior
    // for existing saves that have no dashGap key. Any explicit non-zero value is used as-is.
    type: 'slider',
    key: 'dashGap',
    label: 'Dash Gap',
    min: 0,
    max: 20,
    step: 1,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Grid Dash — square grid drawn with dashed lines.
 * Lighter than a solid grid; the dashes create a rhythmic broken-line texture.
 */
// scheme-mode: semantic
export const gridDash: PatternGenerator = {
  name: 'grid-dash',
  displayName: 'Grid Dash',
  description: 'Square grid drawn with dashed lines for a lighter, broken-line texture',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dashLength = getParam(options, paramDefs, 'dashLength');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    // dashGap defaultValue=0 is a sentinel: fall back to dashLength to preserve the
    // original [dashLength, dashLength] behavior for existing saves.
    const dashGapRaw = getParam(options, paramDefs, 'dashGap');
    const dashGap = dashGapRaw === 0 ? dashLength : dashGapRaw;

    const cell = Math.max(width, height) / (12 * granularity);
    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // At granularity=1 the offset vanishes (identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineWidth;
    ctx.setLineDash([dashLength, dashGap]);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.setLineDash([]);
  },
};
