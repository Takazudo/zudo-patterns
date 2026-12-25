import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'innerRatio',
    label: 'Inner Radius',
    type: 'slider',
    min: 0.28,
    max: 0.55,
    step: 0.01,
    defaultValue: 0.4,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell spacing.
  granularityParam(),
];

function starPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points: number,
  startAngle = -Math.PI / 2,
): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const angle = startAngle + (i * Math.PI) / points;
    const r = i % 2 === 0 ? outerR : innerR;
    if (i === 0) ctx.moveTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
    else ctx.lineTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
  }
  ctx.closePath();
}

// scheme-mode: semantic
export const sevenfoldStar: PatternGenerator = {
  name: 'sevenfold-star',
  displayName: 'Sevenfold Star Tiling',
  description: 'Seven-pointed star rosettes locked into an aperiodic-flavored Islamic field, heptagram cores surrounded by irregular pentagon and rhombus tiles.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');

    // Triangular lattice for 7-fold approximation
    const cell = Math.max(8, (Math.min(width, height) * 0.26) / granularity);
    const rowH = cell * (Math.sqrt(3) / 2);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    const outerR = cell * 0.44;
    const innerR = outerR * innerRatio;
    const points = 7;

    const totalW = cols * cell;
    const totalH = rows * rowH;
    const ox = (width - totalW) / 2 + cell;
    const oy = (height - totalH) / 2 + rowH;

    void bg;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox;
        const cy = row * rowH + oy;

        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        // Draw rhombus/pentagon interstitials
        const interColor = fgColors[((row * 2 + col) * 3 + 1) % fgColors.length];
        ctx.fillStyle = interColor;
        const iR = cell * 0.22;
        // Simple rhombus
        ctx.beginPath();
        ctx.moveTo(cx, cy - iR);
        ctx.lineTo(cx + iR * 0.6, cy);
        ctx.lineTo(cx, cy + iR);
        ctx.lineTo(cx - iR * 0.6, cy);
        ctx.closePath();
        ctx.fill();

        // Draw 7-pointed star, each ray a different color
        for (let i = 0; i < points; i++) {
          const a0 = -Math.PI / 2 + (i * Math.PI * 2) / points;
          const a1 = a0 + Math.PI / points;
          const a2 = a0 + (2 * Math.PI) / points;

          ctx.fillStyle = fgColors[i % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a0) * outerR, cy + Math.sin(a0) * outerR);
          ctx.lineTo(cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR);
          ctx.lineTo(cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR);
          ctx.lineTo(cx, cy);
          ctx.closePath();
          ctx.fill();
        }

        // Outline
        starPolygon(ctx, cx, cy, outerR, innerR, points);
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.5, cell * 0.025);
        ctx.stroke();
      }
    }
  },
};
