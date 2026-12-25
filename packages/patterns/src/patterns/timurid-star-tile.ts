import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'points',
    label: 'Star Points',
    type: 'slider',
    min: 8,
    max: 12,
    step: 2,
    defaultValue: 10,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  colorOffsetParam(),
];

/**
 * Timurid star tile — the ten/twelve-fold pierced star tile of Samarkand and
 * Herat mosaic faience. Each cell carries a filled n-fold star whose concave
 * points create the negative-space "kite" cells between neighbours; a stroked
 * inner star echoes the outline, and short connector spokes lace tile to tile.
 * Built strictly by radial division (compass-and-straightedge).
 */
// scheme-mode: semantic — bg fill + filled n-fold star + echo outline + connectors cycled from fg pool
export const timuridStarTile: PatternGenerator = {
  name: 'timurid-star-tile',
  displayName: 'Timurid Star Tile',
  description: 'The pierced ten- and twelve-fold star tile of Timurid mosaic faience — a filled radial star whose concave points carve negative kite cells, echoed by an inner outline and laced tile-to-tile with connector spokes.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.025);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    const rOut = cell * 0.46;
    const rIn = cell * 0.22;

    const star = (cx: number, cy: number, ro: number, ri: number): void => {
      ctx.beginPath();
      for (let k = 0; k < points * 2; k++) {
        const a = (Math.PI / points) * k - Math.PI / 2;
        const rr = k % 2 === 0 ? ro : ri;
        const px = cx + rr * Math.cos(a);
        const py = cy + rr * Math.sin(a);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Filled star body.
        ctx.fillStyle = pick(idx);
        star(cx, cy, rOut, rIn);
        ctx.fill();

        // Echoed inner outline.
        ctx.strokeStyle = pick(idx + 1);
        star(cx, cy, rOut * 0.62, rIn * 0.62);
        ctx.stroke();

        // Connector spokes toward the four neighbour tiles (the lacing strap).
        ctx.strokeStyle = pick(idx + 2);
        for (let k = 0; k < 4; k++) {
          const a = (Math.PI / 2) * k;
          ctx.beginPath();
          ctx.moveTo(cx + rOut * Math.cos(a), cy + rOut * Math.sin(a));
          ctx.lineTo(cx + (cell * 0.5) * Math.cos(a), cy + (cell * 0.5) * Math.sin(a));
          ctx.stroke();
        }
        idx++;
      }
    }
  },
};
