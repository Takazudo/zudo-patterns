import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 9,
    modulationProfile: 'structural',
  },
  {
    key: 'tilesPerSide',
    label: 'Tiles Per Side',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 13;

/**
 * Lévy C curve: recursively replace each segment with two segments meeting at a
 * right angle (the apex sits on the segment's perpendicular bisector at half the
 * length). Accumulate the polyline points iteratively-via-recursion (bounded by
 * MAX_DEPTH so segment count = 2^depth never explodes).
 */
function levySegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  depth: number,
  out: Array<[number, number]>,
): void {
  if (depth === 0) {
    out.push([bx, by]);
    return;
  }
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const dx = (bx - ax) / 2;
  const dy = (by - ay) / 2;
  // Apex offset perpendicular to the half-segment.
  const apexX = mx - dy;
  const apexY = my + dx;
  levySegment(ax, ay, apexX, apexY, depth - 1, out);
  levySegment(apexX, apexY, bx, by, depth - 1, out);
}

// scheme-mode: semantic — bg fill + Lévy C curve polylines from fg pool
export const levyCTessellation: PatternGenerator = {
  name: 'levy-c-tessellation',
  displayName: 'Lévy C Tessellation',
  description: 'Tiled Lévy C curves whose right-angle folds curl into self-similar tessellating scrolls',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      2,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );

    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    // Build the curve in a unit-ish local frame then fit to tile bounds.
    const pts: Array<[number, number]> = [[0, 0]];
    levySegment(0, 0, 1, 0, depth, pts);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of pts) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const spanX = Math.max(0.0001, maxX - minX);
    const spanY = Math.max(0.0001, maxY - minY);
    const margin = Math.min(tileW, tileH) * 0.08;
    const scale = Math.min((tileW - 2 * margin) / spanX, (tileH - 2 * margin) / spanY);
    const fitW = spanX * scale;
    const fitH = spanY * scale;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let colorIdx = Math.floor(colorStart) % fgColors.length;
    const segPerColor = Math.max(1, Math.floor(pts.length / Math.max(1, fgColors.length)));

    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        const ox = tx * tileW + (tileW - fitW) / 2;
        const oy = ty * tileH + (tileH - fitH) / 2;
        colorIdx = (colorIdx + 1) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const px = ox + (pts[i][0] - minX) * scale;
          const py = oy + (pts[i][1] - minY) * scale;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          if (i > 0 && i % segPerColor === 0) {
            ctx.stroke();
            colorIdx = (colorIdx + 1) % fgColors.length;
            ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
            ctx.beginPath();
            ctx.moveTo(px, py);
          }
        }
        ctx.stroke();
      }
    }
  },
};
