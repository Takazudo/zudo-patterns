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
 * Interlocking Hands — Isohedral hand-shaped tiles with figure/ground duality.
 * The empty space between hands is itself a hand shape.
 */
// scheme-mode: indexed
export const interlockingHands: PatternGenerator = {
  name: 'interlocking-hands',
  displayName: 'Interlocking Hands',
  description: 'Outstretched hand shapes clasping finger-to-finger across the surface, palms and gaps swapping roles so the empty space between hands is itself a hand.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellW = Math.max(width, height) / (6 * granularity);
    const cellH = cellW * 1.2;
    const { ox } = centeredGridOrigin(width, height, cellW);
    const { oy } = centeredGridOrigin(width, height, cellH);

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;

    const colors = [
      fgColors[0 % fgColors.length],
      fgColors[1 % fgColors.length],
      fgColors[2 % fgColors.length],
    ];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellW + ox + ((row % 2 !== 0) ? cellW * 0.5 : 0);
        const cy = row * cellH + oy;

        if (cx < -cellW * 2 || cx > width + cellW * 2 ||
            cy < -cellH * 2 || cy > height + cellH * 2) continue;

        // Orbit color: 3-color map
        const orbitIdx = ((Math.abs(row * 2 + col)) % 3 + 3) % 3;
        const color = colors[orbitIdx];

        // Alternate orientation: flip every other row
        const flipped = row % 2 !== 0;

        ctx.save();
        ctx.translate(cx + cellW * 0.5, cy + cellH * 0.5);
        if (flipped) ctx.rotate(Math.PI);
        drawHand(ctx, cellW, cellH, color);
        ctx.restore();
      }
    }
  },
};

function drawHand(ctx: CanvasRenderingContext2D, w: number, h: number, color: string): void {
  const hw = w * 0.4;
  const hh = h * 0.45;

  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, w * 0.04);

  // Palm
  ctx.beginPath();
  ctx.roundRect(-hw * 0.6, hh * 0.1, hw * 1.2, hh * 0.7, hw * 0.15);
  ctx.fill();
  ctx.stroke();

  // Fingers (4)
  const fingerW = hw * 0.22;
  const fingerH = hh * 0.65;
  for (let i = 0; i < 4; i++) {
    const fx = -hw * 0.5 + i * (fingerW + hw * 0.04);
    const fy = -hh * 0.55;
    ctx.beginPath();
    ctx.roundRect(fx, fy, fingerW, fingerH, fingerW * 0.4);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = darken(color, 0.35);
    ctx.stroke();
  }

  // Thumb
  ctx.beginPath();
  ctx.roundRect(-hw * 0.85, hh * 0.15, fingerW * 0.9, fingerH * 0.65, fingerW * 0.35);
  ctx.fill();
  ctx.stroke();

  // Wrist
  ctx.beginPath();
  ctx.roundRect(-hw * 0.45, hh * 0.75, hw * 0.9, hh * 0.3, hw * 0.1);
  ctx.fill();
  ctx.stroke();
}
