import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'dotRadius',
    label: 'Dot Radius',
    type: 'slider',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'spacingRatio',
    label: 'Spacing Ratio',
    type: 'slider',
    min: 2,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  {
    key: 'rowOffsetFraction',
    label: 'Row Offset',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    key: 'dotColorIndex',
    label: 'Dot Color',
    type: 'select',
    options: [
      { value: 0, label: 'Color 1' },
      { value: 1, label: 'Color 2' },
      { value: 2, label: 'Color 3' },
      { value: 3, label: 'Color 4' },
      { value: 4, label: 'Color 5' },
      { value: 5, label: 'Color 6' },
      { value: 6, label: 'Color 7' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Half-drop staggered dot grid — alternate rows are offset by half a spacing unit,
 * producing the classic polka-dot offset (brick-layout) arrangement.
 */
// scheme-mode: semantic
export const polkaDotsOffset: PatternGenerator = {
  name: 'polka-dots-offset',
  displayName: 'Polka Dots Offset',
  description: 'Half-drop staggered dot grid — alternate rows shifted for offset polka-dot layout',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRadius = getParam(options, paramDefs, 'dotRadius');
    const spacingRatio = getParam(options, paramDefs, 'spacingRatio');
    const rowOffsetFraction = getParam(options, paramDefs, 'rowOffsetFraction');
    const dotColorIndex = getParam(options, paramDefs, 'dotColorIndex');
    const radius = baseRadius / granularity;
    const spacing = radius * spacingRatio;

    // Center the base dot lattice so granularity scales symmetrically from the
    // canvas center. The per-row half-cell offset (xOffset) is unchanged.
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    const dotColor = fgColors[Math.floor(dotColorIndex) % fgColors.length];
    ctx.fillStyle = dotColor;

    for (let row = -2; row < rows; row++) {
      const xOffset = (row % 2 === 0) ? 0 : spacing * rowOffsetFraction;
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing + ox + xOffset;
        const cy = row * spacing + oy;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
