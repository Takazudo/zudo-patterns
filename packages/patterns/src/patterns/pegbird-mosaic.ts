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
 * Pegbird Mosaic — Stylised long-tailed birds in diagonal glide interlock.
 * Each tail slots into the next beak in a marching diagonal of feathered tiles.
 */
// scheme-mode: indexed
export const pegbirdMosaic: PatternGenerator = {
  name: 'pegbird-mosaic',
  displayName: 'Pegbird Mosaic',
  description: 'Stylised long-tailed birds dovetailed into a herringbone-like interlock, each tail slotting into the next beak in a marching diagonal of feathered tiles.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileW = Math.max(width, height) / (6 * granularity);
    const tileH = tileW * 0.75;
    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, tileH);

    // Diagonal offset: each row shifts right by half tileW
    const cols = Math.ceil(width / tileW) + 6;
    const rows = Math.ceil(height / tileH) + 6;

    const numColors = Math.min(4, fgColors.length);
    const colorsList = fgColors.slice(0, numColors);

    for (let row = -3; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        // Diagonal glide: offset per row by half tile width
        const cx = col * tileW + ox + (row % 2) * (tileW * 0.5);
        const cy = row * tileH + oy;

        if (cx < -tileW * 3 || cx > width + tileW * 3 ||
            cy < -tileH * 3 || cy > height + tileH * 3) continue;

        // Color cycles along diagonals: diagonal index = row + col
        const diagIdx = ((row + col) % numColors + numColors) % numColors;
        const color = colorsList[diagIdx];

        ctx.save();
        ctx.translate(cx + tileW * 0.5, cy + tileH * 0.5);
        drawPegbird(ctx, tileW, tileH, color);
        ctx.restore();
      }
    }
  },
};

function drawPegbird(ctx: CanvasRenderingContext2D, w: number, h: number, color: string): void {
  const hw = w * 0.45;
  const hh = h * 0.45;

  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, w * 0.04);

  // Long-tailed bird silhouette
  ctx.beginPath();
  ctx.moveTo(hw, 0);               // beak tip
  ctx.lineTo(hw * 0.5, -hh * 0.5); // upper beak
  ctx.lineTo(hw * 0.1, -hh * 0.6); // forehead
  ctx.lineTo(-hw * 0.3, -hh * 0.5);// nape
  ctx.lineTo(-hw, -hh * 0.8);      // tail feathers top (very long)
  ctx.lineTo(-hw * 1.2, -hh * 0.4);// tail tip top
  ctx.lineTo(-hw * 1.0, 0);        // tail mid
  ctx.lineTo(-hw * 1.2, hh * 0.4); // tail tip bottom
  ctx.lineTo(-hw, hh * 0.7);       // tail feathers bottom
  ctx.lineTo(-hw * 0.2, hh * 0.5); // rump
  ctx.lineTo(hw * 0.3, hh * 0.6);  // belly
  ctx.lineTo(hw * 0.7, hh * 0.2);  // breast
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Wing
  ctx.beginPath();
  ctx.moveTo(0, -hh * 0.3);
  ctx.quadraticCurveTo(-hw * 0.4, -hh * 0.9, -hw * 0.6, -hh * 0.3);
  ctx.quadraticCurveTo(-hw * 0.3, -hh * 0.1, 0, -hh * 0.3);
  ctx.closePath();
  ctx.fillStyle = darken(color, 0.15);
  ctx.fill();

  // Eye
  ctx.beginPath();
  ctx.arc(hw * 0.5, -hh * 0.3, Math.max(1, w * 0.05), 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.6);
  ctx.fill();
}
