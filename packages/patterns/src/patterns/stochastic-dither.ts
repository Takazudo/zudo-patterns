import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'cellSize', label: 'Grain Size', type: 'slider', min: 2, max: 12, step: 1, defaultValue: 4 },
  { key: 'noiseScale', label: 'Tone Scale', type: 'slider', min: 0.003, max: 0.03, step: 0.001, defaultValue: 0.012 },
  { key: 'noiseOctaves', label: 'Tone Detail', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 3 },
  { key: 'dotFrac', label: 'Grain Coverage', type: 'slider', min: 0.4, max: 1.1, step: 0.05, defaultValue: 0.9, advanced: true },
  granularityParam(),
];

/**
 * Stochastic Dither — frequency-modulated (FM) screening: ink grains of fixed
 * size are scattered with random placement, and the LOCAL DENSITY (not the dot
 * size) tracks the tone field. A per-cell random threshold is compared against
 * the tone so darker regions fire more grains, giving the grainless, moiré-free
 * look of stochastic / FM printing.
 */
// scheme-mode: minimal-2 — bg paper + single ink grain color
export const stochasticDither: PatternGenerator = {
  name: 'stochastic-dither',
  displayName: 'Stochastic Dither',
  description: 'FM stochastic screening — fixed-size grains scattered by tone-driven density',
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

    const radius = (cell * dotFrac) / 2;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Unconditional non-empty guard.
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(0.5, radius), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand() unconditionally to keep the PRNG sequence stable.
        const threshold = rand();
        const jx = (rand() - 0.5) * cell;
        const jy = (rand() - 0.5) * cell;
        const cx = col * cell + jx;
        const cy = row * cell + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const darkness = 1 - (fbm(noise, cx * noiseScale, cy * noiseScale, noiseOctaves) + 1) / 2;
        // Fire a grain when local darkness exceeds the per-cell random threshold.
        if (darkness > threshold) {
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(0.4, radius), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
