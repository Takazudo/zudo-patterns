import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — cellSize → stepped (int; A-type granularity LABEL but no
// `granularity` flag, so NOT 'granularity'), f1Weight/f2Weight → smooth (float).
const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    // Min raised from 10 to 30 to match the actual floor clamped in code (pgen#2462).
    // The 10-29 range was a dead zone — values were silently clamped to 30.
    min: 30,
    max: 150,
    step: 5,
    defaultValue: 80,
  },
  {
    key: 'f1Weight',
    label: 'F1 Weight',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    key: 'f2Weight',
    label: 'F2 Weight',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // gradientStopCount: number of fg colors used in the gradient (formerly hardcoded 4). (pgen#2462)
  { key: 'gradientStopCount', label: 'Gradient Stop Count', type: 'slider', min: 1, max: 7, step: 1, defaultValue: 4, advanced: true },
  // contrastFactor: distance normalization divisor as multiple of cellSize (formerly hardcoded 1.5). (pgen#2462)
  { key: 'contrastFactor', label: 'Contrast Factor', type: 'slider', min: 0.5, max: 3, step: 0.1, defaultValue: 1.5, advanced: true },
];

/**
 * Worley (cellular) noise pattern — renders distance values from random seed points.
 * Uses F1 and F2-F1 distances to create stone wall / cracked earth textures.
 */
// scheme-mode: semantic — bg + Worley-cell colors from fg pool
export const worley: PatternGenerator = {
  name: 'worley',
  displayName: 'Worley',
  description: 'An organic cellular texture of interlocking patches that reads like a dry-stone wall or cracked, parched earth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    // Read params
    const f1Weight = getParam(options, paramDefs, 'f1Weight');
    const f2Weight = getParam(options, paramDefs, 'f2Weight');
    const gradientStopCount = Math.max(1, Math.min(7, Math.round(getParam(options, paramDefs, 'gradientStopCount'))));
    const contrastFactor = getParam(options, paramDefs, 'contrastFactor');

    // Grid-based approach for efficient nearest-neighbor lookup
    // cellSize slider min raised to 30 (matches the floor); no dead zone. (pgen#2462)
    const cellSize = Math.max(30, Math.floor(getParam(options, paramDefs, 'cellSize')));
    const gridCols = Math.ceil(width / cellSize) + 2;
    const gridRows = Math.ceil(height / cellSize) + 2;

    // Generate one seed point per grid cell (with jitter), stored in a 2D grid
    // Grid indices offset by 1 so grid cell (-1,-1) maps to index (0,0)
    const grid: { x: number; y: number }[][] = [];
    for (let gy = -1; gy < gridRows; gy++) {
      const row: { x: number; y: number }[] = [];
      for (let gx = -1; gx < gridCols; gx++) {
        row.push({
          x: (gx + rand()) * cellSize,
          y: (gy + rand()) * cellSize,
        });
      }
      grid.push(row);
    }

    // Find max possible distance for normalization; contrastFactor controls the divisor (formerly hardcoded 1.5). (pgen#2462)
    const maxDist = cellSize * contrastFactor;

    // Build gradient from palette colors (pre-parsed to RGB); gradientStopCount controls fg stop count. (pgen#2462)
    const gradientStops = [bg, ...fgColors.slice(0, gradientStopCount)].map((hex) => hexToRgb(hex));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let f1 = Infinity;
        let f2 = Infinity;

        // Determine which grid cell this pixel belongs to, then search 3x3 neighborhood
        const gcx = Math.floor(x / cellSize) + 1; // +1 for the -1 offset
        const gcy = Math.floor(y / cellSize) + 1;

        for (let dy = -1; dy <= 1; dy++) {
          const ry = gcy + dy;
          if (ry < 0 || ry >= grid.length) continue;
          const row = grid[ry];
          for (let dx = -1; dx <= 1; dx++) {
            const rx = gcx + dx;
            if (rx < 0 || rx >= row.length) continue;
            const seed = row[rx];
            const sdx = x - seed.x;
            const sdy = y - seed.y;
            const dist = Math.sqrt(sdx * sdx + sdy * sdy);

            if (dist < f1) {
              f2 = f1;
              f1 = dist;
            } else if (dist < f2) {
              f2 = dist;
            }
          }
        }

        // Use F2 - F1 for prominent cell borders
        const edgeValue = Math.min(1, (f2 - f1) / maxDist);
        // Use F1 for distance gradient within cells
        const distValue = Math.min(1, f1 / maxDist);

        // Blend: use edgeValue for border prominence, distValue for inner shading
        const t = edgeValue * f2Weight + distValue * f1Weight;

        // Map t to gradient (inline RGB lerp — avoids hex parse/format per pixel)
        const gradientPos = t * (gradientStops.length - 1);
        const stopIdx = Math.min(
          Math.floor(gradientPos),
          gradientStops.length - 2,
        );
        const stopT = gradientPos - stopIdx;
        const [r1, g1, b1] = gradientStops[stopIdx];
        const [r2, g2, b2] = gradientStops[stopIdx + 1];
        const r = r1 + (r2 - r1) * stopT;
        const g = g1 + (g2 - g1) * stopT;
        const b = b1 + (b2 - b1) * stopT;
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
