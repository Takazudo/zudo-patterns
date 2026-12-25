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
 * Butterfly Interlock — Spread-winged butterflies meshed wing-tip to wing-tip in sixfold rosette.
 * The spaces between bodies resolve into yet more butterflies of a shifted hue.
 */
// scheme-mode: indexed
export const butterflyInterlock: PatternGenerator = {
  name: 'butterfly-interlock',
  displayName: 'Butterfly Interlock',
  description: 'Spread-winged butterflies meshed wing-tip to wing-tip in a sixfold rosette, the spaces between bodies resolving into yet more butterflies of a shifted hue.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = Math.max(width, height) / (5 * granularity);

    // Hexagonal grid (6-fold symmetry)
    const hexW = cellSize * Math.sqrt(3);
    const hexH = cellSize * 2;
    const rowH = hexH * 0.75;
    const { ox } = centeredGridOrigin(width, height, hexW);
    const { oy } = centeredGridOrigin(width, height, rowH);

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    // Color orbits: 2 complementary colors for figure/ground
    const c0 = fgColors[0 % fgColors.length];
    const c1 = fgColors[1 % fgColors.length];
    const c2 = fgColors[3 % fgColors.length];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hexW + (row % 2 !== 0 ? hexW * 0.5 : 0) + ox;
        const cy = row * rowH + oy;

        if (cx < -cellSize * 3 || cx > width + cellSize * 3 ||
            cy < -cellSize * 3 || cy > height + cellSize * 3) continue;

        // 6 butterflies per hex cell at 60-degree increments
        for (let i = 0; i < 6; i++) {
          const angle = (i * Math.PI) / 3;
          const colorIdx = ((i + row + col) % 3 + 3) % 3;
          const color = [c0, c1, c2][colorIdx];

          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          drawButterfly(ctx, cellSize * 0.55, color);
          ctx.restore();
        }
      }
    }
  },
};

function drawButterfly(ctx: CanvasRenderingContext2D, size: number, color: string): void {
  const s = size;

  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, size * 0.06);

  // Upper wing (left)
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(-s * 0.8, -s * 0.3, -s * 0.9, -s * 0.9);
  ctx.quadraticCurveTo(-s * 0.3, -s * 0.8, 0, -s * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Upper wing (right)
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(s * 0.8, -s * 0.3, s * 0.9, -s * 0.9);
  ctx.quadraticCurveTo(s * 0.3, -s * 0.8, 0, -s * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Lower wing (left) — smaller
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(-s * 0.6, s * 0.2, -s * 0.7, s * 0.65);
  ctx.quadraticCurveTo(-s * 0.2, s * 0.6, 0, s * 0.15);
  ctx.closePath();
  ctx.fillStyle = lighten(color, 0.1);
  ctx.fill();
  ctx.stroke();

  // Lower wing (right)
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(s * 0.6, s * 0.2, s * 0.7, s * 0.65);
  ctx.quadraticCurveTo(s * 0.2, s * 0.6, 0, s * 0.15);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Body
  ctx.beginPath();
  ctx.ellipse(0, -s * 0.1, s * 0.06, s * 0.35, 0, 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.4);
  ctx.fill();

  // Antennae
  ctx.strokeStyle = darken(color, 0.4);
  ctx.lineWidth = Math.max(0.5, size * 0.04);
  ctx.beginPath();
  ctx.moveTo(-s * 0.05, -s * 0.4);
  ctx.quadraticCurveTo(-s * 0.3, -s * 0.7, -s * 0.2, -s * 0.95);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(s * 0.05, -s * 0.4);
  ctx.quadraticCurveTo(s * 0.3, -s * 0.7, s * 0.2, -s * 0.95);
  ctx.stroke();
}
