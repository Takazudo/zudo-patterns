import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'divisions',
    label: 'Divisions',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'flowerRatio',
    label: 'Flower Size',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.32,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Patola ikat — double-ikat diamond-and-flower grid. A field of nested
 * diamonds with stepped (pixelated) edges to evoke the resist-tied warp/weft
 * blur, each diamond centred on an eight-petal flower rosette.
 */
// scheme-mode: semantic — bg + diamond/flower colors from fg pool
export const patolaIkat: PatternGenerator = {
  name: 'patola-ikat',
  displayName: 'Patola Ikat',
  description: 'Patola double-ikat diamond-and-flower grid with stepped resist edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.max(2, Math.round(getParam(options, paramDefs, 'divisions')));
    const flowerRatio = getParam(options, paramDefs, 'flowerRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const base = Math.floor(rand() * fgColors.length);
    const steps = 6; // stepped-edge resolution per diamond half

    const steppedDiamond = (cx: number, cy: number, r: number): void => {
      // Build a staircase diamond outline for the ikat blur look.
      ctx.beginPath();
      const seg = r / steps;
      // top -> right
      ctx.moveTo(cx, cy - r);
      for (let i = 0; i < steps; i++) {
        const x = cx + seg * (i + 1);
        const y0 = cy - r + seg * i;
        ctx.lineTo(x - seg, y0);
        ctx.lineTo(x, y0 + seg);
      }
      // right -> bottom
      for (let i = 0; i < steps; i++) {
        const x = cx + r - seg * i;
        const y = cy + seg * i;
        ctx.lineTo(x, y + seg);
        ctx.lineTo(x - seg, y + seg);
      }
      // bottom -> left
      for (let i = 0; i < steps; i++) {
        const x = cx - seg * i;
        const y = cy + r - seg * i;
        ctx.lineTo(x - seg, y);
        ctx.lineTo(x - seg, y - seg);
      }
      // left -> top
      for (let i = 0; i < steps; i++) {
        const x = cx - r + seg * i;
        const y = cy - seg * i;
        ctx.lineTo(x, y - seg);
        ctx.lineTo(x + seg, y - seg);
      }
      ctx.closePath();
      ctx.fill();
    };

    const flower = (cx: number, cy: number, r: number, color: string): void => {
      ctx.fillStyle = color;
      for (let p = 0; p < 8; p++) {
        const a = (Math.PI / 4) * p;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        ctx.beginPath();
        ctx.arc(px, py, r * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const dCol = fgColors[wrapIndex(base + colorOffset + ((col + row) % 2), fgColors.length)];
        const innerCol = fgColors[(base + colorOffset + 3) % fgColors.length];
        const flowerCol = fgColors[(base + colorOffset + 5) % fgColors.length];
        const r = cell * 0.46;

        ctx.fillStyle = dCol;
        steppedDiamond(cx, cy, r);
        ctx.fillStyle = innerCol;
        steppedDiamond(cx, cy, r * 0.6);

        flower(cx, cy, cell * flowerRatio, flowerCol);
      }
    }
  },
};
