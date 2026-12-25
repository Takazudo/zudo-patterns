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
 * Seahorse Tessellation — Curved seahorse silhouettes in nested columns with glide symmetry.
 * Each curled tail cradles the snout of the figure beside it across the whole field.
 */
// scheme-mode: indexed
export const seahorseTessellation: PatternGenerator = {
  name: 'seahorse-tessellation',
  displayName: 'Seahorse Tessellation',
  description: 'Curved seahorse silhouettes interlocking belly-to-back in nested columns, each curled tail cradling the snout of the figure beside it across the whole field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileW = Math.max(width, height) / (5 * granularity);
    const tileH = tileW * 1.4;
    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, tileH);

    const cols = Math.ceil(width / tileW) + 4;
    const rows = Math.ceil(height / tileH) + 4;

    // Color by column parity: 2 colors
    const c0 = fgColors[0 % fgColors.length];
    const c1 = fgColors[1 % fgColors.length];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Column parity offset: glide symmetry
        const offsetY = (col % 2 !== 0) ? tileH * 0.5 : 0;
        const cx = col * tileW + ox;
        const cy = row * tileH + oy + offsetY;

        if (cx < -tileW * 2 || cx > width + tileW * 2 ||
            cy < -tileH * 2 || cy > height + tileH * 2) continue;

        const color = (col % 2 === 0) ? c0 : c1;

        ctx.save();
        ctx.translate(cx + tileW * 0.5, cy + tileH * 0.5);
        drawSeahorse(ctx, tileW, tileH, color);
        ctx.restore();
      }
    }
  },
};

function drawSeahorse(ctx: CanvasRenderingContext2D, w: number, h: number, color: string): void {
  const hw = w * 0.38;
  const hh = h * 0.45;

  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, w * 0.05);

  // Head with snout pointing up-right
  ctx.beginPath();
  ctx.arc(hw * 0.2, -hh * 0.75, hw * 0.25, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Snout (beak-like)
  ctx.beginPath();
  ctx.moveTo(hw * 0.3, -hh * 0.75);
  ctx.lineTo(hw * 0.85, -hh * 0.6);
  ctx.lineTo(hw * 0.7, -hh * 0.5);
  ctx.lineTo(hw * 0.15, -hh * 0.62);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Neck and body curving down
  ctx.beginPath();
  ctx.moveTo(-hw * 0.1, -hh * 0.55);  // left neck
  ctx.quadraticCurveTo(-hw * 0.5, -hh * 0.2, -hw * 0.4, hh * 0.1);
  ctx.quadraticCurveTo(-hw * 0.3, hh * 0.4, 0, hh * 0.5);
  // Curled tail
  ctx.quadraticCurveTo(hw * 0.4, hh * 0.65, hw * 0.5, hh * 0.45);
  ctx.quadraticCurveTo(hw * 0.55, hh * 0.2, hw * 0.3, hh * 0.1);
  ctx.quadraticCurveTo(hw * 0.5, -hh * 0.2, hw * 0.45, -hh * 0.5);
  ctx.lineTo(hw * 0.2, -hh * 0.5);   // right neck
  ctx.quadraticCurveTo(hw * 0.3, -hh * 0.6, hw * 0.4, -hh * 0.72);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Dorsal fin (crown)
  ctx.beginPath();
  ctx.moveTo(-hw * 0.1, -hh * 0.55);
  ctx.lineTo(-hw * 0.4, -hh * 0.85);
  ctx.lineTo(-hw * 0.1, -hh * 0.75);
  ctx.lineTo(hw * 0.1, -hh * 0.9);
  ctx.lineTo(hw * 0.2, -hh * 0.72);
  ctx.closePath();
  ctx.fillStyle = darken(color, 0.15);
  ctx.fill();
  ctx.stroke();

  // Eye
  ctx.beginPath();
  ctx.arc(hw * 0.15, -hh * 0.8, Math.max(1, w * 0.06), 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.6);
  ctx.fill();

  // Fin
  ctx.beginPath();
  ctx.moveTo(-hw * 0.35, hh * 0.1);
  ctx.quadraticCurveTo(-hw * 0.7, hh * 0.2, -hw * 0.55, hh * 0.35);
  ctx.quadraticCurveTo(-hw * 0.2, hh * 0.3, -hw * 0.15, hh * 0.15);
  ctx.closePath();
  ctx.fillStyle = darken(color, 0.1);
  ctx.fill();
}
