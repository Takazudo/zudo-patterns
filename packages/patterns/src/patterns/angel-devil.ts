import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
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
 * Angel-Devil Lattice — Light winged figures and dark horned counterparts in fourfold rotation.
 * Each pale angel silhouette is outlined by the gap of its shadow devil twin.
 */
// scheme-mode: indexed
export const angelDevil: PatternGenerator = {
  name: 'angel-devil',
  displayName: 'Angel-Devil Lattice',
  description: 'Light winged figures and dark horned counterparts interlocking in a fourfold rotational field, each pale silhouette outlined by the gap of its shadow twin.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = Math.max(width, height) / (6 * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const angelColor = lighten(fgColors[0 % fgColors.length], 0.25);
    const devilColor = darken(fgColors[1 % fgColors.length], 0.25);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + cellSize * 0.5 + ox;
        const cy = row * cellSize + cellSize * 0.5 + oy;

        if (cx < -cellSize * 2 || cx > width + cellSize * 2 ||
            cy < -cellSize * 2 || cy > height + cellSize * 2) continue;

        // 4-fold rotation: orbit index from (row+col) parity determines which quarter
        const orbit = ((row % 2 + 2) % 2) * 2 + ((col % 2 + 2) % 2);
        const isAngel = orbit < 2;
        const color = isAngel ? angelColor : devilColor;
        const angle = (orbit * Math.PI) / 2;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        if (isAngel) {
          drawAngel(ctx, cellSize, color);
        } else {
          drawDevil(ctx, cellSize, color);
        }
        ctx.restore();
      }
    }
  },
};

function drawAngel(ctx: CanvasRenderingContext2D, size: number, color: string): void {
  const s = size * 0.42;
  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.3);
  ctx.lineWidth = Math.max(0.5, size * 0.03);

  // Body
  ctx.beginPath();
  ctx.ellipse(0, s * 0.1, s * 0.25, s * 0.35, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Wings left
  ctx.beginPath();
  ctx.moveTo(-s * 0.2, -s * 0.1);
  ctx.quadraticCurveTo(-s * 0.9, -s * 0.6, -s * 0.7, s * 0.2);
  ctx.quadraticCurveTo(-s * 0.4, s * 0.1, -s * 0.2, s * 0.1);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Wings right
  ctx.beginPath();
  ctx.moveTo(s * 0.2, -s * 0.1);
  ctx.quadraticCurveTo(s * 0.9, -s * 0.6, s * 0.7, s * 0.2);
  ctx.quadraticCurveTo(s * 0.4, s * 0.1, s * 0.2, s * 0.1);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Head
  ctx.beginPath();
  ctx.arc(0, -s * 0.4, s * 0.2, 0, Math.PI * 2);
  ctx.fillStyle = lighten(color, 0.1);
  ctx.fill();

  // Halo
  ctx.beginPath();
  ctx.arc(0, -s * 0.65, s * 0.22, 0, Math.PI * 2);
  ctx.strokeStyle = lighten(color, 0.3);
  ctx.lineWidth = Math.max(1, size * 0.04);
  ctx.stroke();
}

function drawDevil(ctx: CanvasRenderingContext2D, size: number, color: string): void {
  const s = size * 0.42;
  ctx.fillStyle = color;
  ctx.strokeStyle = lighten(color, 0.3);
  ctx.lineWidth = Math.max(0.5, size * 0.03);

  // Body
  ctx.beginPath();
  ctx.ellipse(0, s * 0.1, s * 0.25, s * 0.35, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Bat wings left
  ctx.beginPath();
  ctx.moveTo(-s * 0.2, 0);
  ctx.lineTo(-s, -s * 0.5);
  ctx.lineTo(-s * 0.7, -s * 0.1);
  ctx.lineTo(-s * 0.5, -s * 0.4);
  ctx.lineTo(-s * 0.3, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Bat wings right
  ctx.beginPath();
  ctx.moveTo(s * 0.2, 0);
  ctx.lineTo(s, -s * 0.5);
  ctx.lineTo(s * 0.7, -s * 0.1);
  ctx.lineTo(s * 0.5, -s * 0.4);
  ctx.lineTo(s * 0.3, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Head
  ctx.beginPath();
  ctx.arc(0, -s * 0.4, s * 0.2, 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.1);
  ctx.fill();

  // Horns
  ctx.fillStyle = darken(color, 0.2);
  ctx.beginPath();
  ctx.moveTo(-s * 0.12, -s * 0.57);
  ctx.lineTo(-s * 0.25, -s * 0.85);
  ctx.lineTo(-s * 0.03, -s * 0.58);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(s * 0.12, -s * 0.57);
  ctx.lineTo(s * 0.25, -s * 0.85);
  ctx.lineTo(s * 0.03, -s * 0.58);
  ctx.closePath();
  ctx.fill();

  // Tail
  ctx.beginPath();
  ctx.moveTo(0, s * 0.45);
  ctx.quadraticCurveTo(s * 0.4, s * 0.7, s * 0.3, s * 0.9);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size * 0.05);
  ctx.stroke();
}
