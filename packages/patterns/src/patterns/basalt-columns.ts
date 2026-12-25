import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columnCount',
    label: 'Column Count',
    min: 5,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: indexed
export const basaltColumns: PatternGenerator = {
  name: 'basalt-columns',
  displayName: 'Basalt Column Joints',
  description: 'A top-down view of columnar basalt, mostly hexagonal cooling-joint polygons packed edge to edge like the stepping stones of a giant\'s causeway.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columnCount = Math.round(getParam(options, paramDefs, 'columnCount'));
    const cellSize = Math.max(6, Math.sqrt((width * height) / columnCount) / granularity);

    // Generate seed points on a jittered hex grid (biased toward hexagonal)
    const hexColSpacing = cellSize * Math.sqrt(3);
    const hexRowSpacing = cellSize * 1.5;
    const cols = Math.ceil(width / hexColSpacing) + 3;
    const rows = Math.ceil(height / hexRowSpacing) + 3;

    type Seed = { x: number; y: number; colorIdx: number };
    const seeds: Seed[] = [];

    for (let row = -1; row <= rows; row++) {
      for (let col = -1; col <= cols; col++) {
        const offX = (row % 2) * hexColSpacing * 0.5;
        const bx = col * hexColSpacing + offX;
        const by = row * hexRowSpacing;
        // Small jitter to make it look like natural cooling cracks
        const jx = (rand() - 0.5) * cellSize * 0.35;
        const jy = (rand() - 0.5) * cellSize * 0.35;
        const colorIdx = Math.floor(rand() * fgColors.length);
        seeds.push({ x: bx + jx, y: by + jy, colorIdx });
      }
    }

    // Render Voronoi cells using ImageData
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Parse fgColors to RGB
    const fgRgbs: [number, number, number][] = fgColors.map((hex) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return [r, g, b];
    });

    // For each pixel find nearest seed
    const cellMap = new Int32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let minDist = Infinity;
        let nearest = 0;
        for (let s = 0; s < seeds.length; s++) {
          const dx = x - seeds[s].x;
          const dy = y - seeds[s].y;
          const d = dx * dx + dy * dy;
          if (d < minDist) {
            minDist = d;
            nearest = s;
          }
        }
        cellMap[y * width + x] = nearest;
        const [r, g, b] = fgRgbs[seeds[nearest].colorIdx];
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);

    // Draw thick joint lines (cooling cracks)
    const borderColor = fgColors[fgColors.length - 1];
    const jointWidth = Math.max(1, cellSize * 0.08);
    const borderImageData = ctx.getImageData(0, 0, width, height);
    const bdata = borderImageData.data;

    const br = parseInt(borderColor.slice(1, 3), 16);
    const bg = parseInt(borderColor.slice(3, 5), 16);
    const bb = parseInt(borderColor.slice(5, 7), 16);
    const threshold = jointWidth * jointWidth;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cell = cellMap[y * width + x];
        let isBorder = false;
        // Check neighbors
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
            if (cellMap[ny * width + nx] !== cell) {
              isBorder = true;
              break;
            }
          }
        }
        if (isBorder) {
          // Paint a thick border by marking nearby pixels
          const idx = (y * width + x) * 4;
          bdata[idx] = br;
          bdata[idx + 1] = bg;
          bdata[idx + 2] = bb;
          bdata[idx + 3] = 255;
        }
      }
    }

    // Dilate border
    if (jointWidth > 1) {
      const radius = Math.ceil(jointWidth / 2);
      const borderMask = new Uint8Array(width * height);
      for (let i = 0; i < width * height; i++) {
        if (bdata[i * 4 + 3] === 255 && bdata[i * 4] === br && bdata[i * 4 + 1] === bg && bdata[i * 4 + 2] === bb) {
          const x = i % width;
          const y = Math.floor(i / width);
          for (let dy = -radius; dy <= radius; dy++) {
            for (let dx = -radius; dx <= radius; dx++) {
              if (dx * dx + dy * dy <= threshold) {
                const nx = x + dx;
                const ny = y + dy;
                if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
                  borderMask[ny * width + nx] = 1;
                }
              }
            }
          }
        }
      }
      for (let i = 0; i < width * height; i++) {
        if (borderMask[i]) {
          const idx = i * 4;
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
          data[idx + 3] = 255;
        }
      }
    } else {
      for (let i = 0; i < width * height; i++) {
        if (bdata[i * 4 + 3] === 255 && bdata[i * 4] === br) {
          const idx = i * 4;
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
