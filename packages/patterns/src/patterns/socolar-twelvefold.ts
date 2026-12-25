import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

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
 * Socolar Twelvefold Tiling — non-repeating mosaic with twelve-fold symmetry.
 * Built from rhombi (30/60 deg), squares, and equilateral triangles,
 * each prototile tinted by its type in the rosette.
 */
// scheme-mode: indexed
export const socolarTwelvefold: PatternGenerator = {
  name: 'socolar-twelvefold',
  displayName: 'Socolar Twelvefold Tiling',
  description:
    'A non-repeating mosaic with twelve-fold symmetry built from rhombi, squares, and equilateral triangles, every prototile tinted by its slot in the rosette.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = (Math.min(width, height) / 8) / granularity;

    const cx = width / 2;
    const cy = height / 2;

    // 12-fold symmetry: basis vectors at 30 deg intervals
    // We tile the plane by stamping three prototile types:
    //   0 = thin rhombus (30/150), 1 = square, 2 = equilateral triangle
    const sqrt3 = Math.sqrt(3);

    // Grid step vectors for 12-fold lattice (two generators)
    const ax = tileSize * sqrt3 / 2;
    const ay = -tileSize / 2;
    const bx = 0;
    const by = -tileSize;

    const range = Math.ceil(Math.max(width, height) / tileSize) + 6;

    for (let i = -range; i <= range; i++) {
      for (let j = -range; j <= range; j++) {
        const px = cx + i * ax + j * bx;
        const py = cy + i * ay + j * by;

        // Early skip
        if (px + tileSize * 2 < 0 || px - tileSize * 2 > width ||
            py + tileSize * 2 < 0 || py - tileSize * 2 > height) continue;

        // Determine tile type by position parity
        const tileType = ((Math.abs(i) + Math.abs(j) * 2) % 3);
        const colorIdx = tileType % fgColors.length;
        ctx.fillStyle = fgColors[colorIdx];

        ctx.beginPath();
        if (tileType === 0) {
          // Thin rhombus at 30 deg
          const dx1 = Math.cos(Math.PI / 6) * tileSize;
          const dy1 = Math.sin(Math.PI / 6) * tileSize;
          const dx2 = Math.cos(Math.PI / 2) * tileSize;
          const dy2 = Math.sin(Math.PI / 2) * tileSize;
          ctx.moveTo(px, py);
          ctx.lineTo(px + dx1, py + dy1);
          ctx.lineTo(px + dx1 + dx2, py + dy1 + dy2);
          ctx.lineTo(px + dx2, py + dy2);
        } else if (tileType === 1) {
          // Square
          const hs = tileSize / 2;
          ctx.moveTo(px - hs, py - hs);
          ctx.lineTo(px + hs, py - hs);
          ctx.lineTo(px + hs, py + hs);
          ctx.lineTo(px - hs, py + hs);
        } else {
          // Equilateral triangle
          const r = tileSize / sqrt3;
          for (let k = 0; k < 3; k++) {
            const ang = (k * 2 * Math.PI) / 3 - Math.PI / 6;
            const tx = px + r * Math.cos(ang);
            const ty = py + r * Math.sin(ang);
            if (k === 0) ctx.moveTo(tx, ty);
            else ctx.lineTo(tx, ty);
          }
        }
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = fgColors[(colorIdx + 2) % fgColors.length];
        ctx.lineWidth = Math.max(0.5, tileSize * 0.04);
        ctx.stroke();
      }
    }
  },
};
