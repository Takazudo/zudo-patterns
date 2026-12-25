import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // B-type granularity: scales the box size (higher = bigger / fewer boxes).
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Boxes across one shelf (the larger canvas axis).
  { type: 'slider', key: 'shelfCols', label: 'Boxes Per Shelf', min: 3, max: 16, step: 1, defaultValue: 7 },
  // Depth of the extruded top/side faces as a fraction of box size — the 2.5D pop-out.
  { type: 'slider', key: 'depth', label: 'Box Depth', min: 0.1, max: 0.5, step: 0.02, defaultValue: 0.26 },
  // Darkness of the receding side face vs. the front.
  { type: 'slider', key: 'sideDarken', label: 'Side Darken', min: 0.15, max: 0.7, step: 0.05, defaultValue: 0.4 },
  // Brightness lift of the top face (lit from above).
  { type: 'slider', key: 'topLighten', label: 'Top Lighten', min: 0, max: 0.5, step: 0.05, defaultValue: 0.22 },
];

/**
 * Cube Shelf — rows of 2.5D boxes sitting on shelves like a cubby unit. Each box
 * is an extruded rectangle: a flat front face plus a lit top face and a darker
 * receding side face, giving frontal-perspective depth (vanishing up-and-right).
 * Boxes stack in shelf rows; the shadow gap beneath each shelf seats the row
 * above. Distinct from `voxel-iso-blocks` (true isometric diamond lattice) — this
 * is a head-on shelving view, not a top-down iso field.
 */
// scheme-mode: semantic — bg + per-box color; top lit, side darkened per recession
export const cubeShelf: PatternGenerator = {
  name: 'cube-shelf',
  displayName: 'Cube Shelf',
  description: 'Rows of 2.5D extruded boxes stacked on shelves, each with a lit top and shaded side face for head-on depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const shelfCols = Math.max(3, Math.round(getParam(options, paramDefs, 'shelfCols')));
    const depthFrac = getParam(options, paramDefs, 'depth');
    const sideDarken = getParam(options, paramDefs, 'sideDarken');
    const topLighten = getParam(options, paramDefs, 'topLighten');

    const boxW = (Math.max(width, height) / shelfCols) / granularity;
    const boxH = boxW * 0.78;
    const dpt = boxW * depthFrac; // extrusion depth (top/side faces)
    const rowPitch = boxH + dpt + boxH * 0.16; // shelf-to-shelf vertical spacing

    const cols = Math.ceil(width / boxW) + 4;
    const rows = Math.ceil(height / rowPitch) + 4;
    const { ox } = centeredGridOrigin(width, height, boxW);
    const { oy } = centeredGridOrigin(width, height, rowPitch);

    const colorBase = Math.floor(rand() * fgColors.length);

    // Painter's order: top rows are "further back" — draw back (top) to front
    // (bottom) so lower boxes overlap the extrusion of the row above.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const fx = col * boxW + ox;
        const fy = row * rowPitch + oy + dpt; // leave room above for the top face
        const jitter = Math.floor(rand() * fgColors.length);
        if (fx < -boxW || fx > width + boxW || fy < -rowPitch || fy > height + rowPitch) continue;

        const base = fgColors[wrapIndex(colorBase + col + row * 2 + jitter, fgColors.length)];
        const margin = boxW * 0.08;
        const x0 = fx + margin;
        const y0 = fy;
        const w = boxW - margin * 2;
        const h = boxH;

        // Side face (right, receding) — darkest.
        ctx.fillStyle = darken(base, sideDarken);
        ctx.beginPath();
        ctx.moveTo(x0 + w, y0);
        ctx.lineTo(x0 + w + dpt, y0 - dpt);
        ctx.lineTo(x0 + w + dpt, y0 + h - dpt);
        ctx.lineTo(x0 + w, y0 + h);
        ctx.closePath();
        ctx.fill();

        // Top face (lit) — the box lid receding up-and-right.
        ctx.fillStyle = lighten(base, topLighten);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x0 + dpt, y0 - dpt);
        ctx.lineTo(x0 + w + dpt, y0 - dpt);
        ctx.lineTo(x0 + w, y0);
        ctx.closePath();
        ctx.fill();

        // Front face (base color).
        ctx.fillStyle = base;
        ctx.fillRect(x0, y0, w, h);
      }
    }
  },
};
