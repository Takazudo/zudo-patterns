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
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): dedicated granularity slider.
  // Scales confetti element size; default 1 ⇒ byte-identical (skipped by randomizeDefaults).
  granularityParam(),
  {
    // Dot radius as fraction of cell size (confetti.ts:44).
    key: 'dotRadius',
    label: 'Dot Size',
    type: 'slider',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    // Position jitter amplitude as fraction of cell size (confetti.ts:52).
    key: 'scatter',
    label: 'Scatter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
  {
    // Size wobble spread constant — how much per-dot size can vary (confetti.ts:54).
    // A dot's size = dotRadius * (wobbleMin + rand() * wobbleSpread).
    key: 'sizeVariety',
    label: 'Size Variety',
    type: 'slider',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
];

/**
 * Scattered multi-color confetti dots. Round flecks placed on a jittered grid,
 * each picking a random foreground color, with a per-fleck size wobble.
 */
// scheme-mode: semantic — bg + confetti dots from fg pool
export const confetti: PatternGenerator = {
  name: 'confetti',
  displayName: 'Confetti',
  description: 'Scattered multi-color confetti dots on a solid background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const scatter = getParam(options, paramDefs, 'scatter');
    const sizeVariety = getParam(options, paramDefs, 'sizeVariety');

    // Cell size scales with granularity (bigger granularity ⇒ bigger, sparser dots).
    const cell = (18 / Math.sqrt(density)) * granularity;
    const baseRadius = cell * dotRadius;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand() unconditionally for stable per-cell scatter.
        const jx = (rand() - 0.5) * cell * scatter;
        const jy = (rand() - 0.5) * cell * scatter;
        // wobble min is fixed at 0.55; sizeVariety is the spread (was 0.9).
        const sizeWobble = 0.55 + rand() * sizeVariety;
        const colorIdx = Math.floor(rand() * fgColors.length);

        const x = col * cell + cell / 2 + jx;
        const y = row * cell + cell / 2 + jy;
        const radius = baseRadius * sizeWobble;

        if (x < -radius || x > width + radius || y < -radius || y > height + radius) continue;
        if (radius < 0.4) continue;

        ctx.fillStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
