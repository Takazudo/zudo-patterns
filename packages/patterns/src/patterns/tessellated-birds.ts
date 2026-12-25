import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Tessellated Birds — Glide-reflection bird silhouettes interlocking wing-to-wing.
 * Alternating flight directions fill the plane with no gaps.
 */
// scheme-mode: indexed
export const tessellatedBirds: PatternGenerator = {
  name: 'tessellated-birds',
  displayName: 'Tessellated Birds',
  description: 'Flocking bird shapes interlocking wing-to-wing with no gaps, alternating flight directions so each silhouette nests perfectly into the negative space of its neighbour.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileW = Math.max(width, height) / (6 * granularity);
    const tileH = tileW * 0.6;

    const cols = Math.ceil(width / tileW) + 4;
    const rows = Math.ceil(height / tileH) + 4;

    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, tileH);

    const c0 = fgColors[0 % fgColors.length];
    const c1 = fgColors[1 % fgColors.length];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tileW + ((row % 2 !== 0) ? tileW * 0.5 : 0) + ox;
        const cy = row * tileH + oy;

        if (cx < -tileW * 2 || cx > width + tileW * 2 ||
            cy < -tileH * 2 || cy > height + tileH * 2) continue;

        // Glide reflection: alternate direction per row parity
        const flipped = (row % 2 !== 0);
        const color = flipped ? c1 : c0;

        ctx.save();
        ctx.translate(cx + tileW / 2, cy + tileH / 2);
        if (flipped) ctx.scale(1, -1);
        drawBird(ctx, tileW, tileH, color);
        ctx.restore();
      }
    }
  },
};

function drawBird(ctx: CanvasRenderingContext2D, w: number, h: number, color: string): void {
  const hw = w * 0.5;
  const hh = h * 0.5;

  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.3);
  ctx.lineWidth = Math.max(0.5, w * 0.03);

  // Bird silhouette: body + swept wings
  ctx.beginPath();
  ctx.moveTo(hw, 0);              // beak tip (right)
  ctx.lineTo(hw * 0.5, -hh * 0.5); // upper beak
  ctx.lineTo(0, -hh * 0.3);      // head top
  ctx.lineTo(-hw * 0.4, -hh);    // left wing tip top
  ctx.lineTo(-hw, -hh * 0.2);    // left wing outer
  ctx.lineTo(-hw * 0.6, hh * 0.3);// left wing bottom
  ctx.lineTo(0, hh * 0.5);       // tail base
  ctx.lineTo(hw * 0.3, hh);      // tail tip right
  ctx.lineTo(hw * 0.6, hh * 0.4);// underside
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Eye
  ctx.beginPath();
  ctx.arc(hw * 0.3, -hh * 0.1, Math.max(1, w * 0.04), 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.5);
  ctx.fill();
}
