import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // gridDivisions: B-type granularity control; granularity:true marks the oversample key. More divisions = denser mesh.
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 3, max: 24, step: 1, defaultValue: 9, granularity: true },
  // maxOffset: rgb-shift displacement (px) of the edge color copies for the deepest vertex. (pgen#2904)
  { type: 'slider', key: 'maxOffset', label: 'Max RGB Shift', min: 1, max: 16, step: 0.5, defaultValue: 7 },
  // edgeWidth: stroke width of the crisp mesh edge.
  { type: 'slider', key: 'edgeWidth', label: 'Edge Width', min: 0.5, max: 4, step: 0.5, defaultValue: 1.5, advanced: true },
  // jitter: per-vertex position jitter as a fraction of a cell (mesh irregularity).
  { type: 'slider', key: 'jitter', label: 'Vertex Jitter', min: 0, max: 0.45, step: 0.05, defaultValue: 0.25, advanced: true },
  // ghostAlpha: opacity of the two rgb-shifted edge copies.
  { type: 'slider', key: 'ghostAlpha', label: 'Shift Alpha', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65, advanced: true },
];

/**
 * RGB Shift Mesh — a jittered triangular mesh whose edges are stroked THREE
 * times: two rgb-shifted color copies offset in opposite directions plus the
 * crisp edge on top. The shift magnitude scales with a per-vertex depth, so
 * edges touching "deep" vertices show a wider chromatic fringe and pop forward.
 * Ghost copies (blended via withAlpha) are drawn first, the crisp edge last.
 */
// scheme-mode: semantic — bg + two shifted edge colors + crisp edge from fg pool
export const rgbShiftMesh: PatternGenerator = {
  name: 'rgb-shift-mesh',
  displayName: 'RGB Shift Mesh',
  description: 'A triangular mesh with rgb-shifted edges whose chromatic fringe grows with depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const maxOffset = getParam(options, paramDefs, 'maxOffset');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const jitter = getParam(options, paramDefs, 'jitter');
    const ghostAlpha = getParam(options, paramDefs, 'ghostAlpha');

    const cell = Math.max(width, height) / gridDivisions;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Pre-roll jittered vertex positions + per-vertex depth (deterministic, row-major).
    type V = { x: number; y: number; depth: number };
    const verts: V[][] = [];
    for (let r = -2; r <= rows; r++) {
      const rowVerts: V[] = [];
      for (let c = -2; c <= cols; c++) {
        const jx = (rand() - 0.5) * 2 * jitter * cell;
        const jy = (rand() - 0.5) * 2 * jitter * cell;
        const depth = rand();
        rowVerts.push({ x: c * cell + ox + jx, y: r * cell + oy + jy, depth });
      }
      verts.push(rowVerts);
    }

    const ghostA = fgColors[0 % fgColors.length];
    const ghostB = fgColors[1 % fgColors.length];

    // Each cell is split into two triangles by its diagonal; stroke all three
    // edges of each triangle with the rgb-shifted ghost copies then the crisp edge.
    for (let r = 0; r < verts.length - 1; r++) {
      for (let c = 0; c < verts[r].length - 1; c++) {
        const tl = verts[r][c];
        const tr = verts[r][c + 1];
        const bl = verts[r + 1][c];
        const br = verts[r + 1][c + 1];
        // Cull triangles fully outside the canvas (+margin for the shift).
        const minX = Math.min(tl.x, tr.x, bl.x, br.x);
        const maxX = Math.max(tl.x, tr.x, bl.x, br.x);
        const minY = Math.min(tl.y, tr.y, bl.y, br.y);
        const maxY = Math.max(tl.y, tr.y, bl.y, br.y);
        if (maxX < -maxOffset || minX > width + maxOffset || maxY < -maxOffset || minY > height + maxOffset) continue;

        const crisp = fgColors[(r + c + 2) % fgColors.length];
        // Triangle 1: tl, tr, bl. Triangle 2: tr, br, bl.
        strokeTri(ctx, tl, tr, bl, maxOffset, edgeWidth, ghostA, ghostB, crisp, ghostAlpha);
        strokeTri(ctx, tr, br, bl, maxOffset, edgeWidth, ghostA, ghostB, crisp, ghostAlpha);
      }
    }
  },
};

function strokeTri(
  ctx: CanvasRenderingContext2D,
  a: { x: number; y: number; depth: number },
  b: { x: number; y: number; depth: number },
  c: { x: number; y: number; depth: number },
  maxOffset: number,
  edgeWidth: number,
  ghostA: string,
  ghostB: string,
  crisp: string,
  ghostAlpha: number,
): void {
  // Edge shift magnitude = max vertex depth of the triangle.
  const off = Math.max(a.depth, b.depth, c.depth) * maxOffset;
  // Ghost copies shifted in opposite diagonal directions (rgb split), drawn back-to-front.
  pathTri(ctx, a.x - off, a.y - off, b.x - off, b.y - off, c.x - off, c.y - off);
  ctx.strokeStyle = withAlpha(ghostA, ghostAlpha);
  ctx.lineWidth = edgeWidth;
  ctx.stroke();

  pathTri(ctx, a.x + off, a.y + off, b.x + off, b.y + off, c.x + off, c.y + off);
  ctx.strokeStyle = withAlpha(ghostB, ghostAlpha);
  ctx.lineWidth = edgeWidth;
  ctx.stroke();

  pathTri(ctx, a.x, a.y, b.x, b.y, c.x, c.y);
  ctx.strokeStyle = crisp;
  ctx.lineWidth = edgeWidth;
  ctx.stroke();
}

function pathTri(
  ctx: CanvasRenderingContext2D,
  ax: number, ay: number,
  bx: number, by: number,
  cx: number, cy: number,
): void {
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(cx, cy);
  ctx.closePath();
}
