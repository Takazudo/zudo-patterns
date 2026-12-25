import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'cellSize', label: 'Pixel Size', type: 'slider', min: 2, max: 14, step: 1, defaultValue: 4 },
  { key: 'noiseScale', label: 'Tone Scale', type: 'slider', min: 0.002, max: 0.03, step: 0.001, defaultValue: 0.012 },
  { key: 'noiseOctaves', label: 'Tone Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 3 },
  { key: 'dotFrac', label: 'Dot Size', type: 'slider', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7, advanced: true },
  granularityParam(),
];

/**
 * Error-Diffusion Stipple — a Floyd–Steinberg-style error-diffusion dither of a
 * tone field, rendered as ink dots. Quantization error from each cell is pushed
 * to its right and lower neighbours (the canonical 7/3/5/1 kernel), giving the
 * organic, clustered stipple of newsprint error diffusion rather than a regular grid.
 */
// scheme-mode: minimal-2 — bg paper + single ink from fg pool
export const errorDiffusionStipple: PatternGenerator = {
  name: 'error-diffusion-stipple',
  displayName: 'Error-Diffusion Stipple',
  description: 'Floyd–Steinberg error-diffusion dither rendered as clustered ink stipple',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(1, getParam(options, paramDefs, 'cellSize') / granularity);
    const noiseScale = getParam(options, paramDefs, 'noiseScale') * granularity;
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
    const dotFrac = getParam(options, paramDefs, 'dotFrac');

    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    ctx.fillStyle = ink;

    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;
    const radius = (cell * dotFrac) / 2;

    // Unconditional non-empty guard.
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(0.6, radius), 0, Math.PI * 2);
    ctx.fill();

    // Build the source tone buffer (bounded by cols*rows ≤ width*height).
    const tone: number[] = new Array(cols * rows);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const px = col * cell;
        const py = row * cell;
        tone[row * cols + col] = (fbm(noise, px * noiseScale, py * noiseScale, noiseOctaves) + 1) / 2;
      }
    }

    // Floyd–Steinberg error diffusion over the tone grid.
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const idx = row * cols + col;
        const old = tone[idx];
        const black = old < 0.5 ? 1 : 0; // dark tone → ink dot
        const newVal = black ? 0 : 1;
        const err = old - newVal;
        if (col + 1 < cols) tone[idx + 1] += (err * 7) / 16;
        if (row + 1 < rows) {
          if (col - 1 >= 0) tone[idx + cols - 1] += (err * 3) / 16;
          tone[idx + cols] += (err * 5) / 16;
          if (col + 1 < cols) tone[idx + cols + 1] += (err * 1) / 16;
        }

        if (black) {
          const cx = col * cell;
          const cy = row * cell;
          if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(0.4, radius), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
