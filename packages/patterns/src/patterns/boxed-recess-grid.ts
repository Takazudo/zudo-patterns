import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // B-type granularity: scales the cell size (higher = bigger / fewer wells).
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Wells across the larger canvas axis.
  { type: 'slider', key: 'gridCols', label: 'Grid Columns', min: 2, max: 14, step: 1, defaultValue: 6 },
  // How deep the floor insets toward the center as a fraction of cell size — the recess depth.
  { type: 'slider', key: 'inset', label: 'Recess Depth', min: 0.12, max: 0.42, step: 0.02, defaultValue: 0.28 },
  // Darkness of the recessed inner walls vs. the rim.
  { type: 'slider', key: 'wallDarken', label: 'Wall Darken', min: 0.15, max: 0.7, step: 0.05, defaultValue: 0.42 },
  // Brightness lift of the rim (top lit edge of the box).
  { type: 'slider', key: 'rimLighten', label: 'Rim Lighten', min: 0, max: 0.5, step: 0.05, defaultValue: 0.18 },
];

/**
 * Boxed Recess Grid — a grid of square wells punched INTO the surface. Each cell
 * is a box whose four inner walls are drawn as shaded trapezoids converging on a
 * smaller, darker floor inset toward the center, so the cell reads as a recessed
 * pit. Light walls catch the rim, the far/lower walls darken — the inward step
 * to the floor is the depth cue. Inverse of a raised-block field: depth goes
 * DOWN into the plane, not up out of it.
 */
// scheme-mode: semantic — bg + per-cell box color; walls darkened, rim lightened
export const boxedRecessGrid: PatternGenerator = {
  name: 'boxed-recess-grid',
  displayName: 'Boxed Recess Grid',
  description: 'A grid of recessed square wells with shaded inner walls converging on a sunken floor, reading as pits pressed into the surface',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCols = Math.max(2, Math.round(getParam(options, paramDefs, 'gridCols')));
    const inset = getParam(options, paramDefs, 'inset');
    const wallDarken = getParam(options, paramDefs, 'wallDarken');
    const rimLighten = getParam(options, paramDefs, 'rimLighten');

    const cell = (Math.max(width, height) / gridCols) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const colorBase = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        const jitter = Math.floor(rand() * fgColors.length);
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        const base = fgColors[wrapIndex(colorBase + col + row * 3 + jitter, fgColors.length)];
        const gap = cell * 0.06;
        // Outer box rim.
        const ax = x0 + gap;
        const ay = y0 + gap;
        const bx = x0 + cell - gap;
        const by = y0 + cell - gap;
        // Floor: inset toward center, biased down-right to fake a light-from-top-left pit.
        const dx = (bx - ax) * inset;
        const dy = (by - ay) * inset;
        const fx0 = ax + dx * 0.7;
        const fy0 = ay + dy * 0.7;
        const fx1 = bx - dx * 1.3;
        const fy1 = by - dy * 1.3;

        // Lit rim plate first (the top surface around the hole).
        ctx.fillStyle = lighten(base, rimLighten);
        ctx.fillRect(ax, ay, bx - ax, by - ay);

        // Four inner walls as trapezoids from rim corners to floor corners.
        // Top wall (most lit), left wall (lit), right + bottom walls darker.
        const topWall = darken(base, wallDarken * 0.45);
        const leftWall = darken(base, wallDarken * 0.7);
        const rightWall = darken(base, wallDarken);
        const bottomWall = darken(base, wallDarken * 1.15);

        // top
        fillQuad(ctx, ax, ay, bx, ay, fx1, fy0, fx0, fy0, topWall);
        // left
        fillQuad(ctx, ax, ay, fx0, fy0, fx0, fy1, ax, by, leftWall);
        // right
        fillQuad(ctx, bx, ay, bx, by, fx1, fy1, fx1, fy0, rightWall);
        // bottom
        fillQuad(ctx, ax, by, fx0, fy1, fx1, fy1, bx, by, bottomWall);

        // Sunken floor — darkest, the deepest recession level.
        ctx.fillStyle = darken(base, Math.min(0.92, wallDarken * 1.4));
        ctx.fillRect(fx0, fy0, fx1 - fx0, fy1 - fy0);
      }
    }
  },
};

function fillQuad(
  ctx: CanvasRenderingContext2D,
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
  x3: number, y3: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.closePath();
  ctx.fill();
}
