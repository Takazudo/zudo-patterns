import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Star Size (Granularity)' }),
  {
    key: 'innerRatio',
    label: 'Inner Radius',
    type: 'slider',
    min: 0.25,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.42,
  },
  {
    key: 'pointWidth',
    label: 'Point Width',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.22,
  },
];

/**
 * Nordic Star — 8-point Nordic snowflake stars in a knit-style grid.
 * Each cell renders an 8-point star (selburose-like) filled in a palette
 * color over a contrasting stitch-block background cell.
 */
// scheme-mode: semantic — bg + 8-point stars from fg pool
export const nordicStar: PatternGenerator = {
  name: 'nordic-star',
  displayName: 'Nordic Star',
  description: '8-point Nordic snowflake stars in a knit-style grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const pointWidth = getParam(options, paramDefs, 'pointWidth');

    const tileSize = (Math.max(width, height) / 6) / granularity;
    const outer = tileSize * 0.45;
    const inner = outer * innerRatio;

    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tileSize + tileSize / 2 + ox;
        const cy = row * tileSize + tileSize / 2 + oy;
        const colorBase = Math.floor(rand() * fgColors.length);
        if (cx < -tileSize || cx > width + tileSize || cy < -tileSize || cy > height + tileSize) continue;

        const starColor = fgColors[wrapIndex(colorBase, fgColors.length)];
        const centerColor = fgColors[wrapIndex(colorBase + 2, fgColors.length)];

        // 8 points: alternate outer-tip / inner-notch around the circle
        ctx.fillStyle = starColor;
        ctx.beginPath();
        for (let p = 0; p < 8; p++) {
          const tipAng = (p * Math.PI) / 4 - Math.PI / 2;
          const tipX = cx + Math.cos(tipAng) * outer;
          const tipY = cy + Math.sin(tipAng) * outer;
          const sideAng1 = tipAng - pointWidth;
          const sideAng2 = tipAng + pointWidth;
          const s1x = cx + Math.cos(sideAng1) * inner;
          const s1y = cy + Math.sin(sideAng1) * inner;
          const s2x = cx + Math.cos(sideAng2) * inner;
          const s2y = cy + Math.sin(sideAng2) * inner;
          if (p === 0) ctx.moveTo(s1x, s1y);
          else ctx.lineTo(s1x, s1y);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(s2x, s2y);
        }
        ctx.closePath();
        ctx.fill();

        // center hub
        ctx.fillStyle = centerColor;
        ctx.beginPath();
        ctx.arc(cx, cy, inner * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
