import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    key: 'dotRadius',
    label: 'Dot Radius',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.15,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the diamond/dot color pairing through the fg palette.
  },
];

/**
 * Diamond Dot — each tile is a filled diamond with a contrasting center dot.
 * Creates a polka-like pattern where diamonds tile the background and a circle
 * accent sits at each center.
 */
// scheme-mode: semantic
export const diamondDot: PatternGenerator = {
  name: 'diamond-dot',
  displayName: 'Diamond Dot',
  description: 'Filled diamond tiles each with a contrasting center dot accent',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(6, Math.max(width, height) / getParam(options, paramDefs, 'cellSize'));
    const dotRadiusFraction = getParam(options, paramDefs, 'dotRadius');

    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const hw = cellSize;
    const hh = cellSize;
    const dotR = cellSize * dotRadiusFraction;

    // Center the diamond lattice so granularity scales symmetrically from the
    // canvas center. The grid step is hw*2 horizontally and hh*2 vertically.
    const { ox, oy } = centeredGridOrigin(width, height, hw * 2);

    const cols = Math.ceil(width / (hw * 2)) + 4;
    const rows = Math.ceil(height / (hh * 2)) + 4;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * hw * 2 + ox + (r % 2 !== 0 ? hw : 0);
        const cy = r * hh * 2 + oy;

        if (cx < -hw * 3 || cx > width + hw * 3 || cy < -hh * 3 || cy > height + hh * 3) continue;

        // Diamond fill
        const diamondColor = fgColors[wrapIndex(colorOffset + (c + r * 2), fgColors.length)];
        ctx.fillStyle = diamondColor;
        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.fill();

        // Center dot in contrasting color
        const dotColor = fgColors[wrapIndex(colorOffset + 1 + (c + r * 2), fgColors.length)];
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, dotR), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
