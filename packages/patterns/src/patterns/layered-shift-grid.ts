import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  {
    // Number of stacked lattice layers extruded toward the viewer.
    type: 'slider',
    key: 'layerCount',
    label: 'Layer Count',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    // Per-layer diagonal shift (px at granularity 1) — the extrusion vector.
    type: 'slider',
    key: 'shiftStep',
    label: 'Shift Step',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    // Lattice line thickness as a fraction of cell.
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.04,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.12,
  },
  {
    // Per-layer brightness step — back layers darker, front brightest.
    type: 'slider',
    key: 'depthShade',
    label: 'Depth Shade',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Layered Shift Grid — a square lattice drawn as N stacked copies, each shifted
 * by depth*k along a diagonal and shaded brighter toward the front. The
 * differential diagonal shift between identical lattice layers reads as an
 * extruded 3D grid box. Drawn back-to-front (darkest back layer first).
 */
// scheme-mode: semantic — bg + lattice color (depth-shaded extrusion layers) from fg pool
export const layeredShiftGrid: PatternGenerator = {
  name: 'layered-shift-grid',
  displayName: 'Layered Shift Grid',
  description: 'A lattice extruded into 3D by stacking shifted, depth-shaded copies of the grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const layerCount = Math.max(1, Math.round(getParam(options, paramDefs, 'layerCount')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / gridDivisions / granularity;
    const shiftStep = getParam(options, paramDefs, 'shiftStep') / granularity;
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const depthShade = getParam(options, paramDefs, 'depthShade');

    // Pick the lattice color + diagonal direction up front (unconditional rand).
    const baseColor = fgColors[Math.floor(rand() * fgColors.length)];
    const dirSign = rand() < 0.5 ? -1 : 1;
    const lw = Math.max(0.6, cell * lineWidthFrac);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Back-to-front: deepest layer (l = layerCount-1) first, darkest.
    for (let l = layerCount - 1; l >= 0; l--) {
      const sx = l * shiftStep * dirSign;
      const sy = l * shiftStep;
      // Front layer (l=0) brightest; receding layers progressively darker.
      const shade = depthShade * l;
      const color = l === 0 ? lighten(baseColor, 0.12) : darken(baseColor, Math.min(0.8, shade));
      ctx.fillStyle = color;

      // Vertical bars of the lattice.
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox + sx;
        if (x < -cell || x > width + cell) continue;
        ctx.fillRect(x - lw / 2, -cell + sy, lw, height + cell * 2);
      }
      // Horizontal bars of the lattice.
      for (let row = -2; row < rows; row++) {
        const y = row * cell + oy + sy;
        if (y < -cell || y > height + cell) continue;
        ctx.fillRect(-cell + sx, y - lw / 2, width + cell * 2, lw);
      }
    }
  },
};
