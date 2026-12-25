import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 26,
    max: 140,
    step: 1,
    defaultValue: 64,
  },
  {
    // Inner radius ratio of the 8-point star — controls point sharpness.
    type: 'slider',
    key: 'starInner',
    label: 'Star Sharpness',
    min: 0.25,
    max: 0.75,
    step: 0.01,
    defaultValue: 0.42,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Edge Width',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Star-octagon interlace — the octagons-and-stars tiling (4.8.8 with eight-point
 * stars in the gaps): octagons on a square lattice with eight-pointed stars
 * filling the diagonal interstices, an Islamic-geometry style interlocking grid.
 */
// scheme-mode: semantic
export const starOctagonInterlace: PatternGenerator = {
  name: 'star-octagon-interlace',
  displayName: 'Star Octagon Interlace',
  description: 'Octagons with eight-point stars in the gaps — interlaced tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const starInner = getParam(options, paramDefs, 'starInner');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;
    const R = cellSize * 0.5;

    const octagon = (cx: number, cy: number, color: string, stroke: string) => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 4) * i + Math.PI / 8;
        const x = cx + R * Math.cos(a);
        const y = cy + R * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (lineWidth > 0) { ctx.strokeStyle = stroke; ctx.stroke(); }
    };

    const star8 = (cx: number, cy: number, color: string, stroke: string) => {
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = (Math.PI / 8) * i;
        const r = i % 2 === 0 ? R * 0.85 : R * starInner;
        const x = cx + r * Math.cos(a);
        const y = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (lineWidth > 0) { ctx.strokeStyle = stroke; ctx.stroke(); }
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox;
        const cy = row * cellSize + oy;
        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) {
          rand();
          continue;
        }
        const pick = Math.floor(rand() * fgColors.length);
        octagon(cx, cy, fgColors[(pick + colorOffset) % fgColors.length], fgColors[(pick + colorOffset + 4) % fgColors.length]);
        // Star fills the corner gap (offset by half a cell).
        star8(cx + cellSize * 0.5, cy + cellSize * 0.5, fgColors[(pick + colorOffset + 2) % fgColors.length], fgColors[(pick + colorOffset + 5) % fgColors.length]);
      }
    }
  },
};
