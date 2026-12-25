import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Knot Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'lineWidth',
    label: 'Strap Width',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2.5,
  },
  colorOffsetParam(),
];

/**
 * Persian gereh ("knot") strapwork — the interlaced eight-point star-and-cross
 * band-work that underlies Timurid tilework. On a square lattice, alternating
 * cells carry an eightfold star while the interstitial cells carry the linking
 * cross; the straps are stroked as continuous octagonal interlace. The classic
 * star-and-cross gereh built by compass and straightedge.
 */
// scheme-mode: semantic — bg fill + interlaced star + cross strapwork cycled from fg pool
export const persianGereh: PatternGenerator = {
  name: 'persian-gereh',
  displayName: 'Persian Gereh',
  description: 'Persian gereh knotwork — the interlaced eight-point star and linking cross of Timurid tile panels, stroked as continuous octagonal straps that lace edge to edge across a strict geometric grid.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    const rStar = cell * 0.46;
    const rIn = cell * 0.19;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const isStar = (row + col) % 2 === 0;

        if (isStar) {
          // Eight-point star: interleaved long/short radii forming the knot.
          ctx.strokeStyle = pick(idx);
          ctx.beginPath();
          for (let k = 0; k < 16; k++) {
            const a = (Math.PI / 8) * k - Math.PI / 2;
            const rr = k % 2 === 0 ? rStar : rIn;
            const px = cx + rr * Math.cos(a);
            const py = cy + rr * Math.sin(a);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.stroke();
        } else {
          // Linking cross: a rotated square joining the four neighbour stars.
          ctx.strokeStyle = pick(idx + 1);
          ctx.beginPath();
          for (let k = 0; k < 4; k++) {
            const a = (Math.PI / 2) * k;
            const px = cx + rStar * 0.62 * Math.cos(a);
            const py = cy + rStar * 0.62 * Math.sin(a);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.stroke();
        }

        // Connecting straps reaching toward each edge midpoint — the interlace.
        ctx.strokeStyle = pick(idx + 2);
        for (let k = 0; k < 4; k++) {
          const a = (Math.PI / 2) * k - Math.PI / 4;
          const r0 = rStar * 0.55;
          ctx.beginPath();
          ctx.moveTo(cx + r0 * Math.cos(a), cy + r0 * Math.sin(a));
          ctx.lineTo(cx + (cell * 0.5) * Math.cos(a), cy + (cell * 0.5) * Math.sin(a));
          ctx.stroke();
        }
        idx++;
      }
    }
  },
};
