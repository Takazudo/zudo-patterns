import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

// Fg color index options (0..6 covering the 7 fg palette slots)
const COLOR_IDX_OPTIONS = [0, 1, 2, 3, 4, 5, 6].map((v) => ({ value: v, label: `Color ${v + 1}` }));

const paramDefs: ParamDef[] = [
  {
    key: 'triSize',
    label: 'Triangle Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    // Color for even rows — index into shuffled fg palette
    key: 'colorA',
    label: 'Even Row Color',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
  {
    // Color for odd rows — index into shuffled fg palette
    key: 'colorB',
    label: 'Odd Row Color',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
];

/**
 * Single-orientation triangle rows — rows of upward-pointing triangles tightly packed,
 * alternating two foreground colors row by row.
 */
// scheme-mode: semantic
export const trianglesRows: PatternGenerator = {
  name: 'triangles-rows',
  displayName: 'Triangles Rows',
  description: 'Rows of same-orientation triangles packed in a repeating horizontal band',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const triSize = getParam(options, paramDefs, 'triSize');
    // Triangle height: equilateral ratio
    const triH = triSize * (Math.sqrt(3) / 2);
    const halfW = triSize / 2;

    // Anchor the triangular lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (triSize) ≠ Y-pitch (triH) → per-axis call. The
    // per-row half-width X interlace offset is preserved on top of the centered origin
    // (never doubled). At triSize default (granularity=1) the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, triSize);
    const { oy } = centeredGridOrigin(width, height, triH);

    const cols = Math.ceil(width / halfW) + 4;
    const rows = Math.ceil(height / triH) + 4;

    // Pick two colors for alternating rows from the shuffled fg palette
    const colorAIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorA')), fgColors.length - 1);
    const colorBIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorB')), fgColors.length - 1);
    const colorA = fgColors[colorAIdx];
    const colorB = fgColors[colorBIdx];

    for (let row = -2; row < rows; row++) {
      const y = row * triH + oy;
      const rowColor = row % 2 === 0 ? colorA : colorB;
      ctx.fillStyle = rowColor;

      for (let col = -2; col < cols; col++) {
        const offsetX = row % 2 === 0 ? 0 : halfW;
        const x = col * triSize + offsetX + ox;

        // Upward-pointing triangle
        ctx.beginPath();
        ctx.moveTo(x, y + triH);
        ctx.lineTo(x + halfW, y);
        ctx.lineTo(x + triSize, y + triH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
