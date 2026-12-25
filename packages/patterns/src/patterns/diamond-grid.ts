import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 60,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'colorCount',
    label: 'Color Count',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
];

/**
 * Diamond Grid — filled diamond (45°-rotated square) tessellation.
 * Each cell is a solid filled diamond; adjacent cells alternate fg colors.
 * Uses a proper half-drop grid so diamonds tile without overlap or gap.
 */
// scheme-mode: semantic
export const diamondGrid: PatternGenerator = {
  name: 'diamond-grid',
  displayName: 'Diamond Grid',
  description: 'Filled diamond tessellation — 45°-rotated squares tiling the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(6, Math.max(width, height) / getParam(options, paramDefs, 'cellSize'));
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);

    // half-diagonals of each diamond
    const hw = cellSize;
    const hh = cellSize;

    // Proper half-drop diamond tessellation (matches argyle idiom):
    //   Same-row step = 2*hw (diamonds touch edge-to-edge, no overlap)
    //   Row step       = hh
    //   Odd rows offset by hw (half the column step)
    const stepX = hw * 2;
    const stepY = hh;

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-row half-cell offset is unchanged; only the base origin shifts.
    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);

    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * stepX + ox + (r % 2 !== 0 ? hw : 0);
        const cy = r * stepY + oy;

        if (cx < -hw * 3 || cx > width + hw * 3 || cy < -hh * 3 || cy > height + hh * 3) continue;

        const colorIdx = wrapIndex(c + r, colorCount);
        ctx.fillStyle = fgColors[colorIdx % fgColors.length];

        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
