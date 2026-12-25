import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'starRatio',
    label: 'Star Fill Size',
    type: 'slider',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    key: 'innerPointRatio',
    label: 'Star Point Depth',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    key: 'gapAlpha',
    label: 'Outline Strength',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.25,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Octagram Tiling — octagons-and-squares tessellation with star fills.
 * The plane is tiled with regular octagons separated by small squares; each
 * octagon receives an 8-point star fill, the classic 4.8.8 Archimedean lattice.
 */
// scheme-mode: semantic — bg + octagon/star colors from fg pool
export const octagramTiling: PatternGenerator = {
  name: 'octagram-tiling',
  displayName: 'Octagram Tiling',
  description: 'Octagons-and-squares tessellation with 8-point star fills',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const starRatio = getParam(options, paramDefs, 'starRatio');
    const innerPointRatio = getParam(options, paramDefs, 'innerPointRatio');
    const gapAlpha = getParam(options, paramDefs, 'gapAlpha');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.max(width, height) / 7) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const oct = cell * 0.48; // octagon circumradius
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const octagon = (cx: number, cy: number, r: number) => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const ang = (Math.PI * 2 * i) / 8 + Math.PI / 8;
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        const octIdx = Math.floor(rand() * fgColors.length);
        const starIdx = Math.floor(rand() * fgColors.length);
        const octColor = fgColors[(octIdx + colorOffset) % fgColors.length];
        const starColor = fgColors[(starIdx + colorOffset + 1) % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Octagon body.
        octagon(cx, cy, oct);
        ctx.fillStyle = octColor;
        ctx.fill();
        if (gapAlpha > 0) {
          ctx.strokeStyle = withAlpha(darken(octColor, 0.5), gapAlpha);
          ctx.lineWidth = Math.max(1, cell * 0.03);
          ctx.stroke();
        }

        // 8-point star fill.
        const outer = oct * starRatio;
        const inner = outer * innerPointRatio;
        ctx.beginPath();
        for (let i = 0; i < 16; i++) {
          const r = i % 2 === 0 ? outer : inner;
          const ang = (Math.PI * i) / 8 + Math.PI / 8;
          const x = cx + Math.cos(ang) * r;
          const y = cy + Math.sin(ang) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = starColor;
        ctx.fill();
      }
    }
  },
};
