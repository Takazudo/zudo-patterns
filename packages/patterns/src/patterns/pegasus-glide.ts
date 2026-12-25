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
 * Pegasus Glide Tiling — Winged-horse motifs in glide-reflected rows.
 * Alternate rows mirror and offset half a cell so manes and tails dovetail.
 */
// scheme-mode: indexed
export const pegasusGlide: PatternGenerator = {
  name: 'pegasus-glide',
  displayName: 'Pegasus Glide Tiling',
  description: 'Winged-horse motifs marching in glide-reflected rows, each figure stepping half a cell and flipping so manes and tails dovetail into a continuous gallop.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileW = Math.max(width, height) / (5 * granularity);
    const tileH = tileW * 0.65;
    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, tileH);

    const cols = Math.ceil(width / tileW) + 4;
    const rows = Math.ceil(height / tileH) + 4;

    const c0 = fgColors[0 % fgColors.length];
    const c1 = fgColors[2 % fgColors.length];
    const c2 = fgColors[4 % fgColors.length];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const mirrored = row % 2 !== 0;
        const cx = col * tileW + ox + (mirrored ? tileW * 0.5 : 0);
        const cy = row * tileH + oy;

        if (cx < -tileW * 2 || cx > width + tileW * 2 ||
            cy < -tileH * 2 || cy > height + tileH * 2) continue;

        const colorIdx = ((Math.abs(row) % 3) + 3) % 3;
        const color = [c0, c1, c2][colorIdx];

        ctx.save();
        ctx.translate(cx + tileW * 0.5, cy + tileH * 0.5);
        if (mirrored) ctx.scale(-1, 1);
        drawPegasus(ctx, tileW, tileH, color);
        ctx.restore();
      }
    }
  },
};

function drawPegasus(ctx: CanvasRenderingContext2D, w: number, h: number, color: string): void {
  const hw = w * 0.45;
  const hh = h * 0.45;

  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, w * 0.04);

  // Body
  ctx.beginPath();
  ctx.moveTo(hw, hh * 0.1);        // rump
  ctx.quadraticCurveTo(hw * 0.3, hh * 0.6, 0, hh * 0.5); // belly
  ctx.lineTo(-hw * 0.3, hh * 0.3); // chest
  ctx.lineTo(-hw * 0.6, 0);        // neck base
  ctx.lineTo(-hw * 0.4, -hh * 0.7); // head top
  ctx.lineTo(-hw * 0.1, -hh);      // nose
  ctx.lineTo(hw * 0.2, -hh * 0.5); // back of neck
  ctx.quadraticCurveTo(hw * 0.7, -hh * 0.2, hw, hh * 0.1); // back line
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Wing
  ctx.beginPath();
  ctx.moveTo(hw * 0.2, -hh * 0.3);
  ctx.quadraticCurveTo(hw * 0.5, -hh * 1.1, hw * 0.1, -hh * 0.9);
  ctx.quadraticCurveTo(-hw * 0.3, -hh * 0.6, hw * 0.2, -hh * 0.3);
  ctx.closePath();
  ctx.fillStyle = darken(color, 0.1);
  ctx.fill();
  ctx.stroke();

  // Legs (four lines)
  ctx.strokeStyle = darken(color, 0.4);
  ctx.lineWidth = Math.max(1, w * 0.05);
  // Front leg
  ctx.beginPath();
  ctx.moveTo(-hw * 0.2, hh * 0.4);
  ctx.lineTo(-hw * 0.3, hh);
  ctx.stroke();
  // Back leg
  ctx.beginPath();
  ctx.moveTo(hw * 0.5, hh * 0.3);
  ctx.lineTo(hw * 0.4, hh);
  ctx.stroke();

  // Eye
  ctx.beginPath();
  ctx.arc(-hw * 0.3, -hh * 0.75, Math.max(1, w * 0.05), 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.6);
  ctx.fill();

  // Mane
  ctx.strokeStyle = darken(color, 0.25);
  ctx.lineWidth = Math.max(1, w * 0.04);
  for (let i = 0; i < 3; i++) {
    const t = i / 2;
    ctx.beginPath();
    ctx.moveTo(-hw * 0.45 + t * hw * 0.2, -hh * 0.6 + t * hh * 0.2);
    ctx.quadraticCurveTo(-hw * 0.7, -hh * 0.4 + t * hh * 0.15, -hw * 0.5 + t * hw * 0.1, -hh * 0.2 + t * hh * 0.1);
    ctx.stroke();
  }
}
