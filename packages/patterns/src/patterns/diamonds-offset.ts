import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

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
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the per-cell color cycle start through the fg palette.
  },
];

/**
 * Diamonds Offset — half-drop diamond grid where every other column is
 * shifted down by half a cell, creating a brick-like diamond arrangement.
 */
// scheme-mode: semantic
export const diamondsOffset: PatternGenerator = {
  name: 'diamonds-offset',
  displayName: 'Diamonds Offset',
  description: 'Half-drop diamond grid — alternating columns offset by half a cell height',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(4, Math.max(width, height) / getParam(options, paramDefs, 'cellSize'));
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const hw = cellSize;
    const hh = cellSize;

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-column half-cell brick offset is unchanged; only the base origin shifts.
    const { ox } = centeredGridOrigin(width, height, hw * 2);
    const { oy } = centeredGridOrigin(width, height, hh * 2);

    const cols = Math.ceil(width / (hw * 2)) + 4;
    const rows = Math.ceil(height / (hh * 2)) + 4;

    for (let c = -2; c < cols; c++) {
      // Half-drop: odd columns shifted down by hh (brick bond — unchanged)
      const yOffset = (c % 2 !== 0) ? hh : 0;

      for (let r = -2; r < rows; r++) {
        const cx = c * hw * 2 + ox;
        const cy = r * hh * 2 + oy + yOffset;

        if (cx < -hw * 3 || cx > width + hw * 3 || cy < -hh * 3 || cy > height + hh * 3) continue;

        const colorIdx = (colorOffset + r + c) % colorCount;
        ctx.fillStyle = fgColors[wrapIndex(colorIdx, fgColors.length)];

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
