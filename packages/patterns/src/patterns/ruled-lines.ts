import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'marginX',
    label: 'Margin Position',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.15,
  },
  {
    // hardcoded-const: horizontal rule stroke width (was literal 0.8)
    type: 'slider',
    key: 'ruleWidth',
    label: 'Rule Width',
    min: 0.25,
    max: 3,
    step: 0.25,
    defaultValue: 0.8,
    advanced: true,
  },
  {
    // hardcoded-const: vertical margin stroke width (was literal 1.2)
    type: 'slider',
    key: 'marginWidth',
    label: 'Margin Line Width',
    min: 0.25,
    max: 4,
    step: 0.25,
    defaultValue: 1.25,
    advanced: true,
  },
];

/**
 * Ruled Lines — notebook-style horizontal rules with a single vertical margin line.
 * Evokes a classic lined notebook page; margin line in a different fg color.
 */
// scheme-mode: semantic
export const ruledLines: PatternGenerator = {
  name: 'ruled-lines',
  displayName: 'Ruled Lines',
  description: 'Notebook horizontal rules with a vertical margin line',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const marginX = getParam(options, paramDefs, 'marginX');
    const ruleWidth = getParam(options, paramDefs, 'ruleWidth');
    const marginWidth = getParam(options, paramDefs, 'marginWidth');

    // Row height: granularity scales line density
    const lineSpacing = Math.max(width, height) / (16 * granularity);

    // Anchor the ruled-line phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, lineSpacing);
    const rows = Math.ceil(height / lineSpacing) + 4;

    // Horizontal ruled lines
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = ruleWidth;
    ctx.setLineDash([]);

    for (let r = -2; r < rows; r++) {
      const y = r * lineSpacing + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Vertical margin line — use second fg color for contrast
    const mx = width * marginX;
    ctx.strokeStyle = fgColors[1] ?? fgColors[0];
    ctx.lineWidth = marginWidth;

    ctx.beginPath();
    ctx.moveTo(mx, 0);
    ctx.lineTo(mx, height);
    ctx.stroke();
  },
};
