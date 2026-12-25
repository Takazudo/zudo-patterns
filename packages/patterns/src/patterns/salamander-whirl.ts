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
 * Salamander Whirl — Curled salamanders pinwheeling around shared vertices in fourfold rotation.
 * Tails meet noses so the creatures spiral seamlessly without overlap or gap.
 */
// scheme-mode: indexed
export const salamanderWhirl: PatternGenerator = {
  name: 'salamander-whirl',
  displayName: 'Salamander Whirl',
  description: 'Curled salamanders pinwheeling around shared vertices in fourfold rotation, tails meeting noses so the creatures spiral seamlessly without overlap or gap.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = Math.max(width, height) / (5 * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    // 4 colors for 4 rotation sectors
    const colors = [
      fgColors[0 % fgColors.length],
      fgColors[1 % fgColors.length],
      fgColors[2 % fgColors.length],
      fgColors[3 % fgColors.length],
    ];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Each cell contains 4 salamanders at 90-degree rotations around the cell center
        const cx = col * cellSize + ox + cellSize * 0.5;
        const cy = row * cellSize + oy + cellSize * 0.5;

        if (cx < -cellSize * 2 || cx > width + cellSize * 2 ||
            cy < -cellSize * 2 || cy > height + cellSize * 2) continue;

        for (let rot = 0; rot < 4; rot++) {
          const angle = (rot * Math.PI) / 2;
          const colorIdx = (rot + ((Math.abs(row + col)) % 2) * 2) % 4;
          const color = colors[colorIdx];

          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          drawSalamander(ctx, cellSize, color);
          ctx.restore();
        }
      }
    }
  },
};

function drawSalamander(ctx: CanvasRenderingContext2D, size: number, color: string): void {
  const s = size * 0.42;

  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, size * 0.03);

  // Curled body: starts at center (0,0), curls around to s*0.8 radius
  ctx.beginPath();
  // Head end near outer edge at top
  ctx.moveTo(0, -s * 0.8);
  // Right side going down and curling
  ctx.quadraticCurveTo(s * 0.5, -s * 0.7, s * 0.6, -s * 0.3);
  ctx.quadraticCurveTo(s * 0.7, s * 0.1, s * 0.3, s * 0.5);
  // Tail curls back toward center
  ctx.quadraticCurveTo(s * 0.1, s * 0.7, -s * 0.1, s * 0.5);
  ctx.quadraticCurveTo(-s * 0.2, s * 0.2, -s * 0.1, 0);
  // Inner edge back to head
  ctx.quadraticCurveTo(-s * 0.3, -s * 0.3, -s * 0.2, -s * 0.7);
  ctx.quadraticCurveTo(-s * 0.1, -s * 0.85, 0, -s * 0.8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Eye
  ctx.beginPath();
  ctx.arc(s * 0.1, -s * 0.72, Math.max(1, size * 0.05), 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.6);
  ctx.fill();

  // Legs
  ctx.strokeStyle = darken(color, 0.4);
  ctx.lineWidth = Math.max(1, size * 0.04);
  // Front leg
  ctx.beginPath();
  ctx.moveTo(s * 0.45, -s * 0.2);
  ctx.lineTo(s * 0.7, -s * 0.05);
  ctx.stroke();
  // Back leg
  ctx.beginPath();
  ctx.moveTo(s * 0.4, s * 0.3);
  ctx.lineTo(s * 0.65, s * 0.45);
  ctx.stroke();
}
