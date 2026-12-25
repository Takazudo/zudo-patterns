import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Tile Granularity' }),
  {
    key: 'starDepth',
    label: 'Star Depth',
    type: 'slider',
    min: 0.35,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.55,
  },
  {
    key: 'outlineAlpha',
    label: 'Grout Strength',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
];

/**
 * Zellij Star Cross — zellij 8-point-star-and-cross tessellation.
 * Alternating cells carry an 8-point star (khatim) and a four-armed cross that
 * interlock edge-to-edge, the canonical Moroccan zellij star-and-cross field.
 */
// scheme-mode: semantic — bg + star/cross colors from fg pool
export const zellijStarCross: PatternGenerator = {
  name: 'zellij-star-cross',
  displayName: 'Zellij Star Cross',
  description: 'Zellij 8-point-star-and-cross tessellation with interlocking tiles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const starDepth = getParam(options, paramDefs, 'starDepth');
    const outlineAlpha = getParam(options, paramDefs, 'outlineAlpha');

    const cell = Math.max(width, height) / 8 / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const starPath = (cx: number, cy: number, outer: number) => {
      const inner = outer * starDepth;
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const ang = (Math.PI * i) / 8 - Math.PI / 2;
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    // Four-armed cross occupying the gap cell.
    const crossPath = (cx: number, cy: number, s: number) => {
      const a = s * 0.28; // arm half-thickness
      const b = s * 0.5; // arm reach
      ctx.beginPath();
      ctx.moveTo(cx - a, cy - a);
      ctx.lineTo(cx - a, cy - b);
      ctx.lineTo(cx + a, cy - b);
      ctx.lineTo(cx + a, cy - a);
      ctx.lineTo(cx + b, cy - a);
      ctx.lineTo(cx + b, cy + a);
      ctx.lineTo(cx + a, cy + a);
      ctx.lineTo(cx + a, cy + b);
      ctx.lineTo(cx - a, cy + b);
      ctx.lineTo(cx - a, cy + a);
      ctx.lineTo(cx - b, cy + a);
      ctx.lineTo(cx - b, cy - a);
      ctx.closePath();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const color = fgColors[colorIdx % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const isStar = (row + col) % 2 === 0;
        if (isStar) {
          starPath(cx, cy, cell * 0.5);
        } else {
          crossPath(cx, cy, cell);
        }
        ctx.fillStyle = color;
        ctx.fill();

        if (outlineAlpha > 0) {
          ctx.strokeStyle = withAlpha(darken(color, 0.5), outlineAlpha);
          ctx.lineWidth = Math.max(1, cell * 0.04);
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
      }
    }
  },
};
