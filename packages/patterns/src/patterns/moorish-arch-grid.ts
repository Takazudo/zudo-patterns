import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Arch Granularity' }),
  {
    key: 'horseshoe',
    label: 'Horseshoe Curve',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
  },
  {
    key: 'columnWidth',
    label: 'Column Width',
    type: 'slider',
    min: 0.1,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.2,
    advanced: true,
  },
];

/**
 * Moorish Arch Grid — repeating horseshoe / Moorish arch arcade.
 * Rows of horseshoe arches springing from columns form a repeating arcade,
 * with each arch tinted from the palette and voussoir banding on the curve.
 */
// scheme-mode: semantic — bg + arch/column colors from fg pool
export const moorishArchGrid: PatternGenerator = {
  name: 'moorish-arch-grid',
  displayName: 'Moorish Arch Grid',
  description: 'Repeating horseshoe Moorish arch arcade with columns and voussoir banding',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const horseshoe = getParam(options, paramDefs, 'horseshoe');
    const columnWidthFactor = getParam(options, paramDefs, 'columnWidth');

    const cell = Math.max(width, height) / 6 / granularity;
    const archH = cell * 1.3;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / archH) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * archH + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const archColor = fgColors[colorIdx % fgColors.length];
        const colColor = fgColors[(colorIdx + 1) % fgColors.length];

        const cx = x + cell / 2;
        if (x < -cell || x > width + cell || y < -archH || y > height + archH) continue;

        const r = cell * 0.42;
        const springY = y + archH * 0.55;
        const colW = cell * columnWidthFactor;
        const overhang = r * horseshoe;

        // Arch silhouette: semicircle top + horseshoe inward return + jambs.
        ctx.beginPath();
        ctx.moveTo(cx - r, y + archH);
        ctx.lineTo(cx - r, springY);
        // Horseshoe: pull the spring point inward below the diameter line.
        ctx.arc(cx, springY, r, Math.PI, 0, false);
        ctx.lineTo(cx + r, y + archH);
        // Inner return for horseshoe overhang.
        ctx.lineTo(cx + r - overhang * 0.3, springY + overhang);
        ctx.arc(cx, springY, r - colW, 0, Math.PI, true);
        ctx.lineTo(cx - r + overhang * 0.3, y + archH);
        ctx.closePath();
        ctx.fillStyle = archColor;
        ctx.fill();
        ctx.strokeStyle = withAlpha(darken(archColor, 0.4), 0.4);
        ctx.lineWidth = Math.max(1, cell * 0.02);
        ctx.stroke();

        // Keystone highlight.
        ctx.fillStyle = withAlpha(lighten(archColor, 0.4), 0.6);
        ctx.fillRect(cx - colW * 0.4, springY - r, colW * 0.8, r * 0.4);

        // Supporting columns.
        ctx.fillStyle = colColor;
        ctx.fillRect(cx - r, springY, colW, y + archH - springY);
        ctx.fillRect(cx + r - colW, springY, colW, y + archH - springY);
      }
    }
  },
};
