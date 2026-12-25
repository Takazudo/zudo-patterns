import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales speck size + spacing.
  granularityParam(),
  {
    // Speck radius as fraction of cell size (speckle-fine.ts:44).
    key: 'speckSize',
    label: 'Speck Size',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    // Coverage: per-cell presence threshold — fraction of cells that get a speck.
    // A lower value = sparser. Default 0.7 = ~70% of cells have a speck
    // (speckle-fine.ts:58: continue if present > 0.7).
    key: 'coverage',
    label: 'Coverage',
    type: 'slider',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    // Position jitter magnitude as fraction of cell size (speckle-fine.ts:51).
    key: 'scatter',
    label: 'Scatter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  {
    // Size variation spread (speckle-fine.ts:53: sizeWobble = 0.4 + rand()*1.0).
    // Speck size = speckSize * (0.4 + rand() * sizeVariety).
    key: 'sizeVariety',
    label: 'Size Variety',
    type: 'slider',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 1.0,
    advanced: true,
  },
];

/**
 * Speckle-fine: a fine-grain dusting of tiny dots on a jittered grid. Many small
 * specks in foreground colors give a subtle textured-paper / noise-grain feel
 * that reads as a quiet background rather than a busy motif.
 */
// scheme-mode: semantic — bg + fine speckle dots from fg pool
export const speckleFine: PatternGenerator = {
  name: 'speckle-fine',
  displayName: 'Fine Speckle',
  description: 'Fine-grain dusting of tiny speckle dots over a solid base',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const speckSize = getParam(options, paramDefs, 'speckSize');
    const coverage = getParam(options, paramDefs, 'coverage');
    const scatter = getParam(options, paramDefs, 'scatter');
    const sizeVariety = getParam(options, paramDefs, 'sizeVariety');

    // Tight grid for fine grain; spacing shrinks with density, grows with granularity.
    const cell = (6 / Math.sqrt(density)) * granularity;
    const baseRadius = cell * speckSize;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * scatter;
        const jy = (rand() - 0.5) * cell * scatter;
        // Wobble min is fixed at 0.4; sizeVariety is the spread (was 1.0).
        const sizeWobble = 0.4 + rand() * sizeVariety;
        const present = rand(); // sparseness draw — consumed unconditionally
        const colorIdx = Math.floor(rand() * fgColors.length);

        // Leave gaps so the base shows through (keeps it a quiet texture).
        if (present > coverage) continue;

        const x = col * cell + cell / 2 + jx;
        const y = row * cell + cell / 2 + jy;
        const radius = baseRadius * sizeWobble;

        if (x < -radius || x > width + radius || y < -radius || y > height + radius) continue;
        if (radius < 0.25) continue;

        ctx.fillStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
