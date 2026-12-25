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
 * Fish-and-Fowl Tiling — Two complementary motifs (fish below, bird above) sharing every edge.
 * Alternating rows of fish and birds fill the plane in a dual tessellation.
 */
// scheme-mode: indexed
export const fishAndFowl: PatternGenerator = {
  name: 'fish-and-fowl',
  displayName: 'Fish-and-Fowl Tiling',
  description: 'Two creature shapes sharing every edge — fish below and birds above — interlocking into a seamless dual tessellation that fills the plane without overlap.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = Math.max(width, height) / (7 * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const fishColor = fgColors[0 % fgColors.length];
    const birdColor = fgColors[1 % fgColors.length];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox;
        const cy = row * cellSize + oy;

        if (cx < -cellSize * 2 || cx > width + cellSize * 2 ||
            cy < -cellSize * 2 || cy > height + cellSize * 2) continue;

        // Alternate fish/bird by checkerboard parity
        const isFish = (row + col) % 2 === 0;
        const color = isFish ? fishColor : birdColor;

        ctx.save();
        ctx.translate(cx + cellSize * 0.5, cy + cellSize * 0.5);
        if (isFish) {
          drawFish(ctx, cellSize, color);
        } else {
          drawFowl(ctx, cellSize, color);
        }
        ctx.restore();
      }
    }
  },
};

function drawFish(ctx: CanvasRenderingContext2D, size: number, color: string): void {
  const s = size * 0.45;
  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, size * 0.04);

  ctx.beginPath();
  ctx.moveTo(s, 0);              // mouth right
  ctx.quadraticCurveTo(s * 0.3, -s * 0.7, -s * 0.5, -s * 0.5); // dorsal
  ctx.lineTo(-s, 0);             // tail center
  ctx.lineTo(-s * 0.5, s * 0.5); // tail lower fin
  ctx.quadraticCurveTo(-s * 0.2, s * 0.2, s * 0.5, s * 0.4); // belly
  ctx.quadraticCurveTo(s * 0.8, s * 0.15, s, 0); // back to mouth
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Tail fin
  ctx.beginPath();
  ctx.moveTo(-s, 0);
  ctx.lineTo(-s * 1.4, -s * 0.4);
  ctx.lineTo(-s * 1.1, 0);
  ctx.lineTo(-s * 1.4, s * 0.4);
  ctx.closePath();
  ctx.fillStyle = darken(color, 0.15);
  ctx.fill();

  // Eye
  ctx.beginPath();
  ctx.arc(s * 0.5, -s * 0.15, Math.max(1, size * 0.05), 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.6);
  ctx.fill();
}

function drawFowl(ctx: CanvasRenderingContext2D, size: number, color: string): void {
  const s = size * 0.45;
  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, size * 0.04);

  // Bird body
  ctx.beginPath();
  ctx.moveTo(s * 0.6, 0);        // beak
  ctx.lineTo(s * 0.2, -s * 0.4); // head top
  ctx.lineTo(-s * 0.5, -s * 0.8);// wing tip
  ctx.lineTo(-s, -s * 0.2);      // wing outer
  ctx.lineTo(-s * 0.4, s * 0.2); // wing lower
  ctx.lineTo(0, s * 0.5);        // tail top
  ctx.lineTo(s * 0.3, s * 0.8);  // tail tip
  ctx.lineTo(s * 0.5, s * 0.3);  // underside
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Eye
  ctx.beginPath();
  ctx.arc(s * 0.35, -s * 0.2, Math.max(1, size * 0.05), 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.6);
  ctx.fill();
}
