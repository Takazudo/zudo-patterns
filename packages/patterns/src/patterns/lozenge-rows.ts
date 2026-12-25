import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  {
    key: 'cellWidth',
    label: 'Cell Width (Granularity)',
    type: 'slider',
    min: 6,
    max: 80,
    step: 1,
    defaultValue: 28,
  },
  {
    key: 'aspectRatio',
    label: 'Elongation',
    type: 'slider',
    min: 0.3,
    max: 3.0,
    step: 0.1,
    defaultValue: 1.8,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the palette start for row color cycling.
  },
  {
    key: 'rowOffset',
    label: 'Row Offset',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    // Fractional horizontal offset applied to odd rows (0=no offset, 0.5=half-drop, 1=full step).
    // Default 0.5 matches the previous hardcoded half-drop (hw shift).
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Lozenge Rows — rows of elongated diamond (lozenge) shapes arranged in a
 * half-drop offset pattern. Unlike equal-proportion diamonds, lozenges are
 * wider than tall, giving a flatter, more horizontal feel.
 */
// scheme-mode: semantic
export const lozengeRows: PatternGenerator = {
  name: 'lozenge-rows',
  displayName: 'Lozenge Rows',
  description: 'Rows of elongated diamonds (lozenges) with half-drop offset between rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellWidth = Math.max(4, Math.max(width, height) / getParam(options, paramDefs, 'cellWidth'));
    const aspect = getParam(options, paramDefs, 'aspectRatio');

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const rowOffset = getParam(options, paramDefs, 'rowOffset');

    // Lozenge half-diagonals
    const hw = cellWidth;         // half horizontal width
    const hh = cellWidth / aspect; // half vertical height — smaller = more elongated

    const stepX = hw * 2;
    const stepY = hh * 2;

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-row fraction offset is unchanged; only the base origin shifts.
    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);

    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Half-drop: alternate rows offset by rowOffset fraction of stepX (unchanged)
        const cx = c * stepX + ox + (r % 2 !== 0 ? stepX * rowOffset : 0);
        const cy = r * stepY + oy;

        if (cx < -hw * 3 || cx > width + hw * 3 || cy < -hh * 3 || cy > height + hh * 3) continue;

        const colorIdx = wrapIndex(colorOffset + c + r, fgColors.length);
        ctx.fillStyle = fgColors[colorIdx];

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
