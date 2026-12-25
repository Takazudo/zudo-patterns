import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 24, step: 1, defaultValue: 12 },
  // Maximum riser height in tile units — the per-column extrusion that gives
  // the bar-chart depth. Each column re-rolls a height in [min..max].
  { type: 'slider', key: 'maxRise', label: 'Max Rise', min: 1, max: 6, step: 0.5, defaultValue: 3 },
  // Depth of the extrusion offset (right/side face) as a fraction of column width.
  { type: 'slider', key: 'depth', label: 'Extrude Depth', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.4 },
  // Top-face lightening (lit from above).
  { type: 'slider', key: 'topBrightness', label: 'Top Brightness', min: 0, max: 0.5, step: 0.05, defaultValue: 0.25, advanced: true },
  // Side-face darkening (shaded sides).
  { type: 'slider', key: 'sideDarkness', label: 'Side Darkness', min: 0.2, max: 0.85, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Riser columns — a bar-chart-like field of rectangular columns extruded
 * UPWARD by a seeded per-column height. Each column is a fake-3D prism: a lit
 * top face, a bright-ish front face, and a darkened right side, all offset
 * along a fixed extrusion vector. Per-column height variation + the constant
 * extrusion direction make the columns pop. Drawn back-to-front (far columns
 * first) so nearer risers overlap correctly.
 */
// scheme-mode: semantic — bg + front / lit-top / darkened-side from fg pool
export const riserColumns: PatternGenerator = {
  name: 'riser-columns',
  displayName: 'Riser Columns',
  description: 'Bar-chart columns extruded upward, lit on top and shaded on the sides',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const maxRise = getParam(options, paramDefs, 'maxRise');
    const depth = getParam(options, paramDefs, 'depth');
    const topBrightness = getParam(options, paramDefs, 'topBrightness');
    const sideDarkness = getParam(options, paramDefs, 'sideDarkness');

    const tile = Math.max(width, height) / gridDivisions;
    const colW = tile * 0.7;
    // Fixed extrusion offset (up-right) for the depth faces.
    const dx = colW * depth;
    const dy = -colW * depth;

    const { ox, oy } = centeredGridOrigin(width, height, tile);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    // Pre-roll per-cell color + rise height (deterministic, row-major).
    const cellColor: string[][] = [];
    const cellRise: number[][] = [];
    for (let row = -2; row < rows; row++) {
      const cr: string[] = [];
      const hr: number[] = [];
      for (let col = -2; col < cols; col++) {
        cr.push(fgColors[Math.floor(rand() * fgColors.length)]);
        hr.push((0.3 + rand() * 0.7) * maxRise * tile);
      }
      cellColor.push(cr);
      cellRise.push(hr);
    }

    // Back-to-front: top rows are "behind"; draw smaller row index first so the
    // up-extruded columns in front rows overlap the ones behind.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * tile + ox + tile / 2;
        const baseY = row * tile + oy + tile / 2;
        const rise = cellRise[row + 2][col + 2];
        if (baseX < -tile || baseX > width + tile) continue;
        if (baseY < -tile - rise || baseY > height + tile) continue;

        drawColumn(
          ctx,
          baseX,
          baseY,
          colW,
          rise,
          dx,
          dy,
          cellColor[row + 2][col + 2],
          topBrightness,
          sideDarkness,
        );
      }
    }
  },
};

function drawColumn(
  ctx: CanvasRenderingContext2D,
  cx: number,
  baseY: number,
  w: number,
  rise: number,
  dx: number,
  dy: number,
  color: string,
  topBrightness: number,
  sideDarkness: number,
): void {
  const half = w / 2;
  const left = cx - half;
  const right = cx + half;
  const topY = baseY - rise;

  // Right side face (extruded), darkest — draw first so front overlaps it.
  ctx.fillStyle = darken(color, sideDarkness);
  ctx.beginPath();
  ctx.moveTo(right, topY);
  ctx.lineTo(right + dx, topY + dy);
  ctx.lineTo(right + dx, baseY + dy);
  ctx.lineTo(right, baseY);
  ctx.closePath();
  ctx.fill();

  // Top face (lit).
  ctx.fillStyle = lighten(color, topBrightness);
  ctx.beginPath();
  ctx.moveTo(left, topY);
  ctx.lineTo(right, topY);
  ctx.lineTo(right + dx, topY + dy);
  ctx.lineTo(left + dx, topY + dy);
  ctx.closePath();
  ctx.fill();

  // Front face (base color).
  ctx.fillStyle = color;
  ctx.fillRect(left, topY, w, rise);
}
