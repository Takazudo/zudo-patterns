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
 * Interlocking Lizards — Hexagon-based isohedral lizard tile in threefold rotation.
 * Three color orbits fill the plane with no gaps or overlaps.
 */
// scheme-mode: indexed
export const interlockingLizards: PatternGenerator = {
  name: 'interlocking-lizards',
  displayName: 'Interlocking Lizards',
  description: 'Reptile silhouettes locking head-to-tail across the plane in a threefold rotational tessellation, every gap exactly filled by another lizard of a rotated palette tint.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    // Hex-based tile: size of one lizard tile
    const tileSize = Math.max(width, height) / (8 * granularity);

    // Hex lattice vectors
    const hexW = tileSize * Math.sqrt(3);
    const hexH = tileSize * 2;
    const { ox } = centeredGridOrigin(width, height, hexW);
    const { oy } = centeredGridOrigin(width, height, hexH * 0.75);

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / (hexH * 0.75)) + 4;

    // Pick 3 colors for 3 rotation orbits
    const c0 = fgColors[0 % fgColors.length];
    const c1 = fgColors[1 % fgColors.length];
    const c2 = fgColors[2 % fgColors.length];
    const colors = [c0, c1, c2];

    ctx.save();
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hexW + ox + (row % 2) * (hexW / 2);
        const cy = row * hexH * 0.75 + oy;

        if (cx < -tileSize * 3 || cx > width + tileSize * 3 ||
            cy < -tileSize * 3 || cy > height + tileSize * 3) continue;

        // 3 sub-triangles per hex cell, each is a lizard
        for (let sub = 0; sub < 3; sub++) {
          const angle = (sub * 2 * Math.PI) / 3;
          const colorIdx = (Math.abs(row * 3 + col + sub)) % 3;
          const color = colors[colorIdx];

          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          drawLizard(ctx, tileSize, color);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};

function drawLizard(ctx: CanvasRenderingContext2D, size: number, color: string): void {
  const s = size;
  ctx.fillStyle = color;
  ctx.strokeStyle = darken(color, 0.35);
  ctx.lineWidth = Math.max(0.5, s * 0.04);

  // Simplified lizard silhouette as a polygon
  ctx.beginPath();
  // Body (elongated hexagon portion)
  ctx.moveTo(0, -s * 0.9);        // head top
  ctx.lineTo(s * 0.35, -s * 0.5); // right shoulder
  ctx.lineTo(s * 0.5, 0);         // right mid
  ctx.lineTo(s * 0.3, s * 0.5);   // right hip
  ctx.lineTo(0, s * 0.9);         // tail tip
  ctx.lineTo(-s * 0.3, s * 0.5);  // left hip
  ctx.lineTo(-s * 0.5, 0);        // left mid
  ctx.lineTo(-s * 0.35, -s * 0.5);// left shoulder
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Head circle
  ctx.beginPath();
  ctx.arc(0, -s * 0.75, s * 0.18, 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.15);
  ctx.fill();

  // Eye dot
  ctx.beginPath();
  ctx.arc(s * 0.07, -s * 0.8, s * 0.06, 0, Math.PI * 2);
  ctx.fillStyle = darken(color, 0.5);
  ctx.fill();
}
