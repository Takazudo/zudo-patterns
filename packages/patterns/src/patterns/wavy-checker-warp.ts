import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Base checker cell size in px (before granularity fold).
  { type: 'slider', key: 'cell', label: 'Cell Size', min: 8, max: 40, step: 1, defaultValue: 16 },
  // Sinusoidal warp amplitude as a fraction of a cell.
  { type: 'slider', key: 'amplitude', label: 'Warp Amplitude', min: 0, max: 1.5, step: 0.05, defaultValue: 0.6 },
  // Spatial frequency of the warp waves.
  { type: 'slider', key: 'frequency', label: 'Warp Frequency', min: 0.5, max: 6, step: 0.25, defaultValue: 2.5 },
];

/**
 * Wavy checker warp — a checkerboard sampled through a sinusoidal coordinate
 * displacement, so the rigid squares appear to ripple and bulge across the
 * surface even though every cell is the same size.
 */
// scheme-mode: minimal-2
export const wavyCheckerWarp: PatternGenerator = {
  name: 'wavy-checker-warp',
  displayName: 'Wavy Checker Warp',
  description: 'Checkerboard warped through sine displacement so squares ripple',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cell') / granularity;
    const amplitude = getParam(options, paramDefs, 'amplitude') * cell;
    const frequency = getParam(options, paramDefs, 'frequency');

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    const data = ctx.createImageData(width, height);
    const px = data.data;
    const rgbA = [parseInt(colA.slice(1, 3), 16), parseInt(colA.slice(3, 5), 16), parseInt(colA.slice(5, 7), 16)];
    const rgbB = [parseInt(colB.slice(1, 3), 16), parseInt(colB.slice(3, 5), 16), parseInt(colB.slice(5, 7), 16)];

    // Center-rooted warp: phase referenced to canvas center so granularity scales symmetrically.
    const cx = width / 2;
    const cy = height / 2;
    const k = (frequency * Math.PI * 2) / Math.max(width, height);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const wx = x + Math.sin((y - cy) * k) * amplitude;
        const wy = y + Math.sin((x - cx) * k) * amplitude;
        const cellX = Math.floor(wx / cell);
        const cellY = Math.floor(wy / cell);
        const useA = ((cellX + cellY) & 1) === 0;
        const rgb = useA ? rgbA : rgbB;
        const i = (y * width + x) * 4;
        px[i] = rgb[0];
        px[i + 1] = rgb[1];
        px[i + 2] = rgb[2];
        px[i + 3] = 255;
      }
    }
    ctx.putImageData(data, 0, 0);
  },
};
