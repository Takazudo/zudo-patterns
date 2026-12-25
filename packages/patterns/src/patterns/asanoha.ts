import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
  {
    // Hex circumradius factor relative to base cell (r = baseCell * this).
    // hardcoded-const: was 0.9; default keeps today's look.
    key: 'hexRadiusFactor',
    label: 'Hex Radius Factor',
    type: 'slider',
    min: 0.5,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
];

/**
 * Asanoha (hemp-leaf) lattice. Builds a triangular/iso grid, then within each
 * hexagonal cluster connects centers to vertices forming the radiating-diamond
 * six-pointed star characteristic of the hemp-leaf motif. Stroke-only line work.
 */
// scheme-mode: semantic — bg fill + radiating star lattice strokes cycled from fg pool
export const asanoha: PatternGenerator = {
  name: 'asanoha',
  displayName: 'Asanoha',
  description: 'The classic Japanese hemp-leaf motif — interlocking six-point stars drawn from fine straight lines that radiate into diamonds, tiling into a delicate geometric mesh.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const hexRadiusFactor = getParam(options, paramDefs, 'hexRadiusFactor');
    const r = baseCell * hexRadiusFactor; // hex circumradius
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.6, r * 0.045);

    // Per-render color offset — seed-randomized via colorOffset param (rng-choice).
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Pointy-top hex lattice spacing.
    const colW = r * 1.5;
    const rowH = r * Math.sqrt(3);

    // Anchor the flat-top hex lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (colW) ≠ Y-pitch (rowH) → per-axis call. The
    // per-column half-row interlace offset is preserved on top of the centered origin.
    // At granularity=1 (default cellSize) the offsets vanish (identity-at-1).
    const { ox } = centeredGridOrigin(width, height, colW);
    const { oy } = centeredGridOrigin(width, height, rowH);

    const cols = Math.ceil(width / colW) + 2;
    const rows = Math.ceil(height / rowH) + 2;

    // Six hex vertices (pointy-top: first vertex at top).
    const vert = (cx: number, cy: number, k: number): [number, number] => {
      const a = (Math.PI / 3) * k - Math.PI / 2;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    };

    let colorIdx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * colW + ox;
        const cy = row * rowH + (col % 2 === 0 ? 0 : rowH / 2) + oy;

        const verts: Array<[number, number]> = [];
        for (let k = 0; k < 6; k++) verts.push(vert(cx, cy, k));

        // Hex outline.
        ctx.strokeStyle = pick(colorIdx);
        ctx.beginPath();
        ctx.moveTo(verts[0][0], verts[0][1]);
        for (let k = 1; k < 6; k++) ctx.lineTo(verts[k][0], verts[k][1]);
        ctx.closePath();
        ctx.stroke();
        colorIdx++;

        // Three long diagonals (center to alternating vertices) — the star spokes.
        ctx.strokeStyle = pick(colorIdx);
        for (let k = 0; k < 6; k++) {
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(verts[k][0], verts[k][1]);
          ctx.stroke();
        }
        colorIdx++;

        // Radiating diamonds: connect each vertex to the midpoint of the
        // two flanking center-spokes, forming the kite/diamond cells.
        ctx.strokeStyle = pick(colorIdx);
        for (let k = 0; k < 6; k++) {
          const next = (k + 1) % 6;
          const mx = (cx + verts[k][0]) / 2;
          const my = (cy + verts[k][1]) / 2;
          const nx = (cx + verts[next][0]) / 2;
          const ny = (cy + verts[next][1]) / 2;
          ctx.beginPath();
          ctx.moveTo(verts[k][0], verts[k][1]);
          ctx.lineTo(nx, ny);
          ctx.lineTo(verts[next][0], verts[next][1]);
          ctx.lineTo(mx, my);
          ctx.closePath();
          ctx.stroke();
        }
        colorIdx++;
      }
    }
  },
};
