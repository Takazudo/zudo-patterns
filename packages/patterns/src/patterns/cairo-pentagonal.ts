import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Tile Size', min: 20, max: 110, step: 1, defaultValue: 54 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Cairo pentagonal tiling — the basketweave of irregular convex pentagons seen on
 * Cairo street pavements. Built as a square super-cell holding four pentagons
 * arranged in two perpendicular pairs around the cell center.
 */
// scheme-mode: semantic — bg fill + four pentagon orientations colored from fg pool
export const cairoPentagonal: PatternGenerator = {
  name: 'cairo-pentagonal',
  displayName: 'Cairo Pentagonal',
  description: 'Five-sided paving tiles fitted together in the famous Cairo street pattern, their slightly lopsided pentagons interlocking into a honeycomb-like floor.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // P = side of the square super-cell that holds 4 pentagons.
    const P = Math.max(18, cellSize) / granularity;
    const h = P / 2;
    // Apex offset of each pentagon's "roof" point from the cell edge midpoint.
    const a = P * 0.28;

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    const poly = (pts: [number, number][], color: string): void => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    };

    const cols = Math.ceil(width / P) + 4;
    const rows = Math.ceil(height / P) + 4;
    const { ox: gox, oy: goy } = centeredGridOrigin(width, height, P);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Cell origin (top-left corner).
        const ox = col * P + gox;
        const oy = row * P + goy;
        if (ox < -P || ox > width + P || oy < -P || oy > height + P) continue;

        // Consume rand() unconditionally.
        const _u = rand();
        void _u;

        const cx = ox + h;
        const cy = oy + h;
        // Edge midpoints of the cell.
        const top: [number, number] = [cx, oy];
        const bot: [number, number] = [cx, oy + P];
        const lef: [number, number] = [ox, cy];
        const rig: [number, number] = [ox + P, cy];
        // Inner apexes: pushed in from each edge midpoint toward the center.
        const apN: [number, number] = [cx, cy - a];
        const apS: [number, number] = [cx, cy + a];
        const apW: [number, number] = [cx - a, cy];
        const apE: [number, number] = [cx + a, cy];

        const cN = fgColors[colorOffset % fgColors.length];
        const cS = fgColors[(colorOffset + 1) % fgColors.length];
        const cW = fgColors[(colorOffset + 2) % fgColors.length];
        const cE = fgColors[(colorOffset + 3) % fgColors.length];

        // North pentagon: top edge corners → top mid → apexN, sharing left/right apexes.
        poly([[ox, oy], top, [ox + P, oy], apE, apN], cN);
        // East pentagon.
        poly([[ox + P, oy], rig, [ox + P, oy + P], apS, apE], cE);
        // South pentagon.
        poly([[ox + P, oy + P], bot, [ox, oy + P], apW, apS], cS);
        // West pentagon.
        poly([[ox, oy + P], lef, [ox, oy], apN, apW], cW);
      }
    }
  },
};
