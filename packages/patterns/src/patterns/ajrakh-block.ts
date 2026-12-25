import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'divisions',
    label: 'Divisions',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'dotRatio',
    label: 'Corner Dot Size',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.16,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Ajrakh block — a tight block-print grid alternating four-point stars and
 * crosses, with small dots at the grid intersections. Cells alternate two fg
 * colors in a checker for the resist-dyed indigo/madder ajrakh feel.
 */
// scheme-mode: semantic — bg + star/cross/dot colors from fg pool
export const ajrakhBlock: PatternGenerator = {
  name: 'ajrakh-block',
  displayName: 'Ajrakh Block',
  description: 'Ajrakh block-print grid of geometric stars and crosses with corner dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.max(2, Math.round(getParam(options, paramDefs, 'divisions')));
    const dotRatio = getParam(options, paramDefs, 'dotRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const base = Math.floor(rand() * fgColors.length);
    const colA = fgColors[(base + colorOffset) % fgColors.length];
    const colB = fgColors[(base + colorOffset + 2) % fgColors.length];
    const motifCol = fgColors[(base + colorOffset + 4) % fgColors.length];
    const dotCol = fgColors[(base + colorOffset + 1) % fgColors.length];

    const fourStar = (cx: number, cy: number, r: number): void => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const rad = i % 2 === 0 ? r : r * 0.4;
        const a = (Math.PI / 4) * i;
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    };

    const cross = (cx: number, cy: number, r: number): void => {
      const t = r * 0.34;
      ctx.fillRect(cx - t, cy - r, t * 2, r * 2);
      ctx.fillRect(cx - r, cy - t, r * 2, t * 2);
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // checker cell tint
        ctx.fillStyle = (col + row) % 2 === 0 ? colA : colB;
        ctx.fillRect(col * cell + ox, row * cell + oy, cell, cell);

        // motif alternates star / cross
        ctx.fillStyle = motifCol;
        if ((col + row) % 2 === 0) fourStar(cx, cy, cell * 0.36);
        else cross(cx, cy, cell * 0.34);

        // corner dot at the cell's top-left intersection
        if (dotRatio > 0) {
          ctx.fillStyle = dotCol;
          ctx.beginPath();
          ctx.arc(col * cell + ox, row * cell + oy, cell * dotRatio, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
