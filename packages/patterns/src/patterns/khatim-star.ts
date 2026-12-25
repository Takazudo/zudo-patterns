import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'innerRatio',
    label: 'Seal Depth',
    type: 'slider',
    min: 0.25,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.45,
  },
  {
    key: 'outlineAlpha',
    label: 'Outline Strength',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.35,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Khatim Star — tessellation of 8-point khatim (seal of the prophets) stars.
 * Each cell holds an interlocking 8-point star whose concave points lock into
 * the surrounding diagonal squares, producing the classic khatim seal lattice.
 */
// scheme-mode: semantic — bg + khatim star colors from fg pool
export const khatimStar: PatternGenerator = {
  name: 'khatim-star',
  displayName: 'Khatim Star',
  description: '8-point khatim seal star tessellation with interlocking diagonal squares',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const outlineAlpha = getParam(options, paramDefs, 'outlineAlpha');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.max(width, height) / 9) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineJoin = 'round';

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        // Consume rand() unconditionally for PRNG stability, then skip offscreen.
        const colorIdx = Math.floor(rand() * fgColors.length);
        const star = fgColors[(colorIdx + colorOffset) % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const outer = cell * 0.5;
        const inner = outer * innerRatio;
        const points = 8;

        // 16-vertex star: alternating outer/inner radii.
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
        ctx.fillStyle = star;
        ctx.fill();

        if (outlineAlpha > 0) {
          ctx.strokeStyle = withAlpha(darken(star, 0.5), outlineAlpha);
          ctx.lineWidth = Math.max(1, cell * 0.03);
          ctx.stroke();
        }

        // Small central seal accent.
        ctx.beginPath();
        ctx.arc(cx, cy, inner * 0.4, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(bg, 0.5);
        ctx.fill();
      }
    }
  },
};
