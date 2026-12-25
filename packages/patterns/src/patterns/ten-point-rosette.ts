import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Rosette Granularity' }),
  {
    key: 'pointDepth',
    label: 'Point Depth',
    type: 'slider',
    min: 0.3,
    max: 0.75,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    key: 'ringCount',
    label: 'Rosette Rings',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
];

/**
 * Ten-Point Rosette — grid of 10-point geometric rosettes.
 * Each cell holds a 10-point star rosette with concentric rings of decreasing
 * radius, the foundational rosette of decagonal Islamic geometry.
 */
// scheme-mode: semantic — bg + rosette ring colors from fg pool
export const tenPointRosette: PatternGenerator = {
  name: 'ten-point-rosette',
  displayName: 'Ten-Point Rosette',
  description: 'Grid of concentric 10-point geometric rosettes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pointDepth = getParam(options, paramDefs, 'pointDepth');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));

    const cell = Math.max(width, height) / 6 / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const points = 10;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const starPath = (cx: number, cy: number, outer: number) => {
      const inner = outer * pointDepth;
      ctx.beginPath();
      for (let i = 0; i < points * 2; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const ang = (Math.PI * i) / points - Math.PI / 2;
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const baseR = cell * 0.5;
        // Draw rings back (largest) to front (smallest).
        for (let ring = 0; ring < ringCount; ring++) {
          const f = 1 - (ring / ringCount) * 0.7;
          const color = fgColors[(colorIdx + ring) % fgColors.length];
          starPath(cx, cy, baseR * f);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = withAlpha(darken(color, 0.4), 0.4);
          ctx.lineWidth = Math.max(1, cell * 0.02);
          ctx.stroke();
        }

        // Central decagon hub.
        ctx.beginPath();
        for (let i = 0; i < points; i++) {
          const ang = (Math.PI * 2 * i) / points;
          const x = cx + Math.cos(ang) * baseR * 0.16;
          const y = cy + Math.sin(ang) * baseR * 0.16;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = fgColors[(colorIdx + ringCount) % fgColors.length];
        ctx.fill();
      }
    }
  },
};
