import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'lineWeight',
    label: 'Strap Weight',
    type: 'slider',
    min: 0.03,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.07,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size.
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

// scheme-mode: minimal-2
export const starCrossStrap: PatternGenerator = {
  name: 'star-cross-strap',
  displayName: 'Star-and-Cross Strap',
  description: 'Eight-point stars and crosses bound by interlacing straps, the over-under ribbon threading a classic khatam grid into a woven Andalusian lattice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');

    const cell = Math.max(6, (Math.min(width, height) * 0.22) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const fg = fgColors[0];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, cell * lineWeight);
    ctx.strokeStyle = fg;

    void bg;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        const isStarCell = (row + col) % 2 === 0;
        const outerR = cell * 0.44;
        const innerR = cell * 0.18;

        if (isStarCell) {
          // 8-pointed star
          ctx.fillStyle = fg;
          starPolygon(ctx, cx, cy, outerR, innerR, 8);
          ctx.fill();
          // Strap lines between star points
          ctx.beginPath();
          for (let i = 0; i < 8; i += 2) {
            const a1 = -Math.PI / 2 + (i * Math.PI) / 8;
            const a2 = -Math.PI / 2 + ((i + 3) * Math.PI) / 8;
            ctx.moveTo(cx + Math.cos(a1) * outerR, cy + Math.sin(a1) * outerR);
            ctx.lineTo(cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR);
          }
          ctx.stroke();
        } else {
          // Cross shape
          const armW = cell * 0.18;
          const armL = cell * 0.44;
          ctx.fillStyle = fg;
          // Horizontal arm
          ctx.beginPath();
          ctx.rect(cx - armL, cy - armW, armL * 2, armW * 2);
          ctx.fill();
          // Vertical arm
          ctx.beginPath();
          ctx.rect(cx - armW, cy - armL, armW * 2, armL * 2);
          ctx.fill();
        }
      }
    }
  },
};
