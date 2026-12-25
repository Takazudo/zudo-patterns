import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale', type: 'slider', min: 0.003, max: 0.02, step: 0.001, defaultValue: 0.008 },
  { key: 'basinSeeds', label: 'Basin Seeds', type: 'slider', min: 6, max: 40, step: 1, defaultValue: 16 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

/**
 * Watershed Basin Net — drainage basins formed by assigning each cell to its
 * nearest catchment seed (warped by a noise flow field), then drawing the basin
 * divides where neighbouring cells belong to different basins, like the divide
 * lines of a watershed map. Each basin is faintly tinted by its slot.
 */
// scheme-mode: indexed — each basin maps to a fixed palette slot, divides accented
export const watershedBasinNet: PatternGenerator = {
  name: 'watershed-basin-net',
  displayName: 'Watershed Basin Net',
  description: 'Drainage basins partitioned by noise-warped catchment divides',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternColors(options);

    const baseNoiseScale = getParam(options, paramDefs, 'noiseScale');
    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScale = baseNoiseScale * granularity;
    const basinSeeds = Math.max(2, Math.round(getParam(options, paramDefs, 'basinSeeds')));
    const octaves = getParam(options, paramDefs, 'octaves');

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;
    const colorBase = Math.floor(rand() * fgColors.length);

    // Scatter catchment seeds; bound to width*height.
    const seedCount = Math.min(width * height, basinSeeds);
    const seeds: { x: number; y: number }[] = [];
    for (let i = 0; i < seedCount; i++) {
      seeds.push({ x: rand() * width, y: rand() * height });
    }

    // Warp factor applied to sample coords so basin edges meander like real divides.
    const warpAmp = Math.min(width, height) * 0.25;

    const basinAt = (x: number, y: number): number => {
      const wx = x + noise((x + offsetX) * noiseScale, (y + offsetY) * noiseScale) * warpAmp;
      const wy = y + noise((x + offsetX + 500) * noiseScale, (y + offsetY + 500) * noiseScale) * warpAmp;
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < seeds.length; i++) {
        const dx = wx - seeds[i].x;
        const dy = wy - seeds[i].y;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    };

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const parsed = fgColors.map((c) => hexToRgb(c));

    // Precompute basin id per pixel (one fbm-free pass bounded by width*height).
    const basinId = new Int32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        basinId[y * width + x] = basinAt(x, y);
      }
    }

    // octaves consumed via a single fbm tint sample so the param stays meaningful.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const id = basinId[y * width + x];
        const idR = x < width - 1 ? basinId[y * width + x + 1] : id;
        const idD = y < height - 1 ? basinId[(y + 1) * width + x] : id;
        const idx = (y * width + x) * 4;
        const isDivide = id !== idR || id !== idD;
        if (isDivide) {
          // Divides use a hot accent slot.
          const [r, g, b] = parsed[wrapIndex(colorBase, parsed.length)];
          data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
        } else {
          const tint = fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves);
          const tier = (tint + 1) / 2 > 0.5 ? 1 : 0;
          const [r, g, b] = parsed[wrapIndex(colorBase + 1 + id + tier, parsed.length)];
          data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
