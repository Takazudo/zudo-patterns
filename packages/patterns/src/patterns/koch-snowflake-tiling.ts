import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Iteration Depth',
    type: 'slider',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 3,
    // Fractal recursion depth fully re-seeds the curve geometry; key lacks a
    // structural substring so the heuristic says 'stepped' — override to
    // 'structural' (re-build semantics, treat coarsely).
    modulationProfile: 'structural',
  },
  {
    key: 'tileCount',
    label: 'Tile Count',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'fillShapes',
    label: 'Fill Shapes',
    type: 'toggle',
    defaultValue: 1,
  },
  granularityParam(),
  {
    // Starting palette index for sequential tile coloring, drawn once per seed
    // (koch-snowflake-tiling.ts:113).
    key: 'colorOffset',
    label: 'Color Start',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
      { value: 4, label: '4' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  {
    // Snowflake size ratio — the inscribed triangle radius as a fraction of cell.
    // Hardcoded at 0.46 (koch-snowflake-tiling.ts:108).
    key: 'snowflakeSizeRatio',
    label: 'Snowflake Size',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.46,
    advanced: true,
  },
];

const MAX_DEPTH = 5;

interface Pt {
  x: number;
  y: number;
}

/**
 * Koch edge replacement: each segment a->b is split into 4 segments with an
 * outward equilateral bump in the middle third. Applied to every edge to depth N.
 */
function kochEdge(a: Pt, b: Pt): Pt[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const p1: Pt = { x: a.x + dx / 3, y: a.y + dy / 3 };
  const p3: Pt = { x: a.x + (2 * dx) / 3, y: a.y + (2 * dy) / 3 };
  // peak: rotate (p3 - p1) by -60° around p1 (outward for CCW polygons)
  const ex = p3.x - p1.x;
  const ey = p3.y - p1.y;
  const cos = Math.cos(-Math.PI / 3);
  const sin = Math.sin(-Math.PI / 3);
  const peak: Pt = {
    x: p1.x + ex * cos - ey * sin,
    y: p1.y + ex * sin + ey * cos,
  };
  return [a, p1, peak, p3];
}

function kochPolygon(base: Pt[], depth: number): Pt[] {
  let pts = base;
  for (let d = 0; d < depth; d++) {
    const next: Pt[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      next.push(...kochEdge(a, b));
    }
    pts = next;
  }
  return pts;
}

// scheme-mode: semantic — bg fill + Koch snowflakes tiled in a grid, colored from fg pool
export const kochSnowflakeTiling: PatternGenerator = {
  name: 'koch-snowflake-tiling',
  displayName: 'Koch Snowflake Tiling',
  description: 'Six-sided snowflake shapes whose edges fracture into ever-smaller triangular spikes, repeated across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const tileCount = getParam(options, paramDefs, 'tileCount');
    const fillShapes = getParam(options, paramDefs, 'fillShapes') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');

    const depth = Math.max(0, Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))));

    const snowflakeSizeRatio = getParam(options, paramDefs, 'snowflakeSizeRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // granularity > 1 → more, smaller tiles (finer texture); clamp to a sane grid.
    const cols = Math.max(1, Math.min(8, Math.round(tileCount * Math.sqrt(granularity))));
    const cellW = width / cols;
    const rows = Math.max(1, Math.ceil(height / cellW));
    const cellH = height / rows;

    // Base equilateral triangle (CCW) inscribed in a cell, pointing up.
    const r = Math.min(cellW, cellH) * snowflakeSizeRatio;

    ctx.lineWidth = Math.max(0.4, 1.0 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    // colorOffset is seed-randomized via select param (replaces direct rand() draw).
    let colorIdx = colorOffset % fgColors.length;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const cx = (col + 0.5) * cellW;
        const cy = (row + 0.5) * cellH;
        // CCW triangle: angles at 90°, 210°, 330° (pointing up), CCW order.
        const base: Pt[] = [
          { x: cx + r * Math.cos((-90 * Math.PI) / 180), y: cy + r * Math.sin((-90 * Math.PI) / 180) },
          { x: cx + r * Math.cos((150 * Math.PI) / 180), y: cy + r * Math.sin((150 * Math.PI) / 180) },
          { x: cx + r * Math.cos((30 * Math.PI) / 180), y: cy + r * Math.sin((30 * Math.PI) / 180) },
        ];
        const poly = kochPolygon(base, depth);

        const color = fgColors[colorIdx % fgColors.length];
        colorIdx++;

        ctx.beginPath();
        ctx.moveTo(poly[0].x, poly[0].y);
        for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
        ctx.closePath();

        if (fillShapes) {
          ctx.fillStyle = color;
          ctx.fill();
        } else {
          ctx.strokeStyle = color;
          ctx.stroke();
        }
      }
    }
  },
};
