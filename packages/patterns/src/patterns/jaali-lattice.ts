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
    key: 'pierce',
    label: 'Pierce Size',
    type: 'slider',
    min: 0.2,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Jaali — pierced stone-screen lattice. A solid foreground sheet with an
 * octagon-and-square grid of pierced openings revealing the background, edged
 * with a thin inner frame for the carved-stone look.
 */
// scheme-mode: semantic — stone sheet + frame colors from fg pool, bg shows through pierces
export const jaaliLattice: PatternGenerator = {
  name: 'jaali-lattice',
  displayName: 'Jaali Lattice',
  description: 'Pierced jaali stone-screen geometric lattice with octagonal openings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.max(2, Math.round(getParam(options, paramDefs, 'divisions')));
    const pierce = getParam(options, paramDefs, 'pierce');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Consume rand once for stone-color selection (stable PRNG).
    const stoneIdx = Math.floor(rand() * fgColors.length);
    const stone = fgColors[(stoneIdx + colorOffset) % fgColors.length];
    const frame = fgColors[(stoneIdx + colorOffset + 3) % fgColors.length];

    // Solid stone sheet.
    ctx.fillStyle = stone;
    ctx.fillRect(0, 0, width, height);

    // Pierce octagonal openings (cut to bg), framed.
    const r = (cell * pierce) / 2;
    const oct = (cx: number, cy: number, rad: number): void => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 4) * i + Math.PI / 8;
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // frame ring slightly larger
        ctx.fillStyle = frame;
        oct(cx, cy, r * 1.18);
        ctx.fill();
        // pierced hole
        ctx.fillStyle = bg;
        oct(cx, cy, r);
        ctx.fill();

        // small diamond pierce at the cell corner intersections
        ctx.fillStyle = bg;
        ctx.beginPath();
        const dx = cx + cell / 2;
        const dy = cy + cell / 2;
        const d = cell * 0.14;
        ctx.moveTo(dx, dy - d);
        ctx.lineTo(dx + d, dy);
        ctx.lineTo(dx, dy + d);
        ctx.lineTo(dx - d, dy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
