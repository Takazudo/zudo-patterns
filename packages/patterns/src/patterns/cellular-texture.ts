import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'cellCount', label: 'Cell Density', type: 'slider', min: 6, max: 40, step: 1, defaultValue: 18 },
  { key: 'edgeBias', label: 'Edge Sharpness', type: 'slider', min: 0.2, max: 2, step: 0.05, defaultValue: 1 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Cellular Texture — Worley/cellular noise blotch texture.
 *
 * Scatters feature points on a jittered grid; each pixel is colored by its
 * distance to the nearest feature point (F1), producing organic cellular
 * blotches. Distance is sampled on a coarse pixel grid for speed.
 */
// scheme-mode: semantic — bg + cell blotch colors from fg pool
export const cellularTexture: PatternGenerator = {
  name: 'cellular-texture',
  displayName: 'Cellular Texture',
  description: 'An organic blotchy texture of irregular cells, each shaded by how far it sits from scattered seed points — reminiscent of cracked stone, dried scales, or leopard spots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const edgeBias = getParam(options, paramDefs, 'edgeBias');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Grid of feature points (one per cell, jittered). Bounded by cellCount^2.
    const cols = Math.max(2, Math.round((cellCount * granularity)));
    const rows = Math.max(2, Math.round(cellCount * granularity * (height / width)));
    const cellW = width / cols;
    const cellH = height / rows;

    const px: number[] = [];
    const py: number[] = [];
    const pc: number[] = [];
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        px.push((gx + rand()) * cellW);
        py.push((gy + rand()) * cellH);
        pc.push(Math.floor(rand() * fgColors.length));
      }
    }

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 400));
    const maxDist = Math.max(cellW, cellH);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const gx = Math.min(cols - 1, Math.floor(x / cellW));
        const gy = Math.min(rows - 1, Math.floor(y / cellH));
        let best = Infinity;
        let bestIdx = 0;
        // Only check the 3x3 neighborhood of cells.
        for (let ny = gy - 1; ny <= gy + 1; ny++) {
          if (ny < 0 || ny >= rows) continue;
          for (let nx = gx - 1; nx <= gx + 1; nx++) {
            if (nx < 0 || nx >= cols) continue;
            const i = ny * cols + nx;
            const dx = x - px[i];
            const dy = y - py[i];
            const d = dx * dx + dy * dy;
            if (d < best) {
              best = d;
              bestIdx = i;
            }
          }
        }
        const dist = Math.sqrt(best) / maxDist;
        const t = Math.min(1, Math.max(0, Math.pow(1 - dist, edgeBias)));
        const fc = parsedFg[(pc[bestIdx] + colorOffset) % parsedFg.length];
        const r = Math.round(parsedBg[0] + (fc[0] - parsedBg[0]) * t);
        const g = Math.round(parsedBg[1] + (fc[1] - parsedBg[1]) * t);
        const b = Math.round(parsedBg[2] + (fc[2] - parsedBg[2]) * t);

        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
