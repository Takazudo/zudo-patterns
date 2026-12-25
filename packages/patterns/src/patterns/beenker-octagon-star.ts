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
 * Beenker Octagon Star — eight-pointed star clusters from a silver-ratio aperiodic tiling.
 * Stamps octagram star motifs over an Ammann–Beenker-like square-and-rhombus field.
 */
// scheme-mode: semantic
export const beenkerOctagonStar: PatternGenerator = {
  name: 'beenker-octagon-star',
  displayName: 'Beenker Octagon Star',
  description:
    'Eight-pointed star clusters emerging from a silver-ratio aperiodic tiling, bright octagram cores radiating into a non-repeating square-and-rhombus surround.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = (Math.min(width, height) / 7) / granularity;

    // Silver ratio (1 + sqrt(2)) grid
    const sqrt2 = Math.sqrt(2);
    const ax = tileSize;
    const ay = 0;
    const bx = tileSize / sqrt2;
    const by = tileSize / sqrt2;

    const cx = width / 2;
    const cy = height / 2;
    const range = Math.ceil(Math.max(width, height) / tileSize) + 6;

    function drawOctagram(ox: number, oy: number, r: number, colorIdx: number): void {
      // Draw 8-pointed star as two overlapping squares
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];
      for (let sq = 0; sq < 2; sq++) {
        const rotOffset = sq * Math.PI / 4;
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const innerR = r * 0.4;
          const outerAngle = (k * Math.PI) / 4 + rotOffset;
          const innerAngle = outerAngle + Math.PI / 8;
          const ex = ox + r * Math.cos(outerAngle);
          const ey = oy + r * Math.sin(outerAngle);
          const ix = ox + innerR * Math.cos(innerAngle);
          const iy = oy + innerR * Math.sin(innerAngle);
          if (k === 0) ctx.moveTo(ex, ey);
          else ctx.lineTo(ex, ey);
          ctx.lineTo(ix, iy);
        }
        ctx.closePath();
        ctx.fill();
      }
    }

    // Draw background tiles (squares and rhombi)
    for (let i = -range; i <= range; i++) {
      for (let j = -range; j <= range; j++) {
        const px = cx + i * ax + j * bx;
        const py = cy + i * ay + j * by;

        if (px + tileSize * 2 < 0 || px - tileSize * 2 > width ||
            py + tileSize * 2 < 0 || py - tileSize * 2 > height) continue;

        const colorIdx = ((i * 3 + j * 5) % fgColors.length + fgColors.length) % fgColors.length;
        const isSquare = (i + j) % 2 === 0;

        ctx.fillStyle = fgColors[colorIdx];
        ctx.beginPath();
        if (isSquare) {
          const hs = tileSize * 0.45;
          ctx.rect(px - hs, py - hs, hs * 2, hs * 2);
        } else {
          const v1x = Math.cos(Math.PI / 8) * tileSize * 0.45;
          const v1y = Math.sin(Math.PI / 8) * tileSize * 0.45;
          const v2x = Math.cos(3 * Math.PI / 8) * tileSize * 0.45;
          const v2y = Math.sin(3 * Math.PI / 8) * tileSize * 0.45;
          ctx.moveTo(px + v1x, py + v1y);
          ctx.lineTo(px + v2x, py + v2y);
          ctx.lineTo(px - v1x, py - v1y);
          ctx.lineTo(px - v2x, py - v2y);
        }
        ctx.closePath();
        ctx.fill();
      }
    }

    // Draw octagram stars at vertex configurations
    for (let i = -range; i <= range; i++) {
      for (let j = -range; j <= range; j++) {
        if ((i + j) % 4 !== 0) continue;
        const px = cx + i * ax + j * bx;
        const py = cy + i * ay + j * by;

        if (px + tileSize < 0 || px - tileSize > width ||
            py + tileSize < 0 || py - tileSize > height) continue;

        const colorIdx = ((i + j) * 2 % fgColors.length + fgColors.length) % fgColors.length;
        drawOctagram(px, py, tileSize * 0.4, colorIdx);
      }
    }
  },
};
