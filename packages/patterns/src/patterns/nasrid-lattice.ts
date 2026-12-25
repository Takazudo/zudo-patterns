import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Lattice Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'lineWidth',
    label: 'Band Width',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2,
  },
  colorOffsetParam(),
];

/**
 * Nasrid lattice — the interlaced octagon-and-square strapwork of the Alhambra's
 * Nasrid stucco and tile dados. Octagons sit on a square lattice; their diagonal
 * edges meet to form the small interstitial squares, and the over-under band
 * weave is suggested by stroking each octagon edge with breaks where the
 * neighbouring straps cross. A clean 8.8.4 semiregular interlace.
 */
// scheme-mode: semantic — bg fill + octagon strap weave + interstitial square cross cycled from fg pool
export const nasridLattice: PatternGenerator = {
  name: 'nasrid-lattice',
  displayName: 'Nasrid Lattice',
  description: 'The octagon-and-square strap lattice of the Alhambra — interlaced octagons whose diagonal edges frame small squares, stroked as an over-under band weave in the Nasrid 8.8.4 semiregular tiling.',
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

    // Regular octagon inscribed so its flats align to the cell edges.
    const r = cell * 0.5 / Math.cos(Math.PI / 8);

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const verts: Array<[number, number]> = [];
        for (let k = 0; k < 8; k++) {
          const a = (Math.PI / 4) * k + Math.PI / 8;
          verts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }

        // Octagon band — drawn as 8 separate edges with small end-gaps so the
        // crossings read as an over-under weave.
        ctx.strokeStyle = pick(idx);
        for (let k = 0; k < 8; k++) {
          const [ax, ay] = verts[k];
          const [bx, by] = verts[(k + 1) % 8];
          const g = 0.12; // gap fraction at each crossing
          ctx.beginPath();
          ctx.moveTo(ax + (bx - ax) * g, ay + (by - ay) * g);
          ctx.lineTo(ax + (bx - ax) * (1 - g), ay + (by - ay) * (1 - g));
          ctx.stroke();
        }
        idx++;

        // Interstitial square (rotated) at the cell corner — the strap that
        // threads between four octagons.
        ctx.strokeStyle = pick(idx + 1);
        const qx = cx + cell * 0.5;
        const qy = cy + cell * 0.5;
        const sq = cell * 0.5 - r * Math.cos(Math.PI / 8);
        const sr = Math.abs(sq) + cell * 0.08;
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          const a = (Math.PI / 2) * k + Math.PI / 4;
          const px = qx + sr * Math.cos(a);
          const py = qy + sr * Math.sin(a);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
        idx++;
      }
    }
  },
};
