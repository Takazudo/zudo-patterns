import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.2,
    advanced: true,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const isobarMap: PatternGenerator = {
  name: 'isobar-map',
  displayName: 'Isobar Weather Map',
  description:
    'Looping isobars of a synoptic chart, smooth pressure contours nesting into closed highs and lows with the curved gradient lines of a weather forecast map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const octaves = Math.max(2, Math.round(getParam(options, paramDefs, 'octaves')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const noise = createNoise2D(rand);

    // Number of isobar levels driven by granularity
    const levelCount = Math.max(4, Math.round(6 + granularity * 3));
    const freq = 1.2 * granularity;
    const shortEdge = Math.min(width, height);

    // Build per-row height samples for marching-squares-style scan
    // Sample on a grid, then interpolate contour crossings row by row
    const cols = Math.max(64, width);
    const rows = Math.max(64, height);

    // Sample the pressure field at each grid vertex
    const field: number[] = new Array(cols * rows);
    let minH = Infinity;
    let maxH = -Infinity;

    for (let r = 0; r < rows; r++) {
      const ny = (r / (rows - 1) - 0.5);
      for (let c = 0; c < cols; c++) {
        const nx = (c / (cols - 1) - 0.5);
        const h = fbm(noise, nx * freq, ny * freq, octaves);
        field[r * cols + c] = h;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }

    const range = maxH - minH || 1;

    // Draw horizontal scan-line contour lines
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(0.5, lineWidth);
    ctx.lineCap = 'round';

    for (let lvl = 0; lvl < levelCount; lvl++) {
      const threshold = minH + (lvl + 0.5) * (range / levelCount);

      // Scan each row for zero-crossings at this threshold
      for (let r = 0; r < rows - 1; r++) {
        const py0 = (r / (rows - 1)) * height;
        const py1 = ((r + 1) / (rows - 1)) * height;

        for (let c = 0; c < cols - 1; c++) {
          const px0 = (c / (cols - 1)) * width;
          const px1 = ((c + 1) / (cols - 1)) * width;

          const h00 = field[r * cols + c];
          const h10 = field[r * cols + c + 1];
          const h01 = field[(r + 1) * cols + c];
          const h11 = field[(r + 1) * cols + c + 1];

          // Marching squares: find edge crossings
          const corners = [
            { h: h00, x: px0, y: py0 },
            { h: h10, x: px1, y: py0 },
            { h: h11, x: px1, y: py1 },
            { h: h01, x: px0, y: py1 },
          ];

          const crossPoints: { x: number; y: number }[] = [];
          for (let e = 0; e < 4; e++) {
            const a = corners[e];
            const b = corners[(e + 1) % 4];
            if ((a.h < threshold) !== (b.h < threshold)) {
              const t = (threshold - a.h) / (b.h - a.h);
              crossPoints.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
            }
          }

          if (crossPoints.length >= 2) {
            ctx.beginPath();
            ctx.moveTo(crossPoints[0].x, crossPoints[0].y);
            ctx.lineTo(crossPoints[1].x, crossPoints[1].y);
            ctx.stroke();
          }
        }
      }
    }
  },
};
