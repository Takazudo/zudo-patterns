import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Chip Density',
    type: 'slider',
    min: 0.3,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales chip size.
  granularityParam(),
  {
    // Chip base radius as fraction of cell size (terrazzo.ts:43).
    key: 'chipSize',
    label: 'Chip Size',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.32,
  },
  {
    // Chip size wobble spread — how much per-chip size can vary (terrazzo.ts:52).
    // Chip size = chipSize * (0.5 + rand() * sizeVariety).
    key: 'sizeVariety',
    label: 'Size Variety',
    type: 'slider',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 1.0,
    advanced: true,
  },
  {
    // Per-vertex jitter spread — governs chip irregularity (terrazzo.ts:68).
    // Vertex radius = chipRadius * (0.7 + rand() * vertexJitter).
    key: 'irregularity',
    label: 'Irregularity',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Terrazzo: irregular polygonal chips speckled over a solid base. Each chip is
 * a small randomly-rotated convex polygon (3–6 sides) in a foreground color,
 * evoking the flecked stone-composite floor look.
 */
// scheme-mode: semantic — bg base + terrazzo chips from fg pool
export const terrazzo: PatternGenerator = {
  name: 'terrazzo',
  displayName: 'Terrazzo',
  description: 'Speckled stone-composite chips scattered on a solid base',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const chipSize = getParam(options, paramDefs, 'chipSize');
    const sizeVariety = getParam(options, paramDefs, 'sizeVariety');
    const irregularity = getParam(options, paramDefs, 'irregularity');

    const cell = (22 / Math.sqrt(density)) * granularity;
    const baseChip = cell * chipSize;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell;
        const jy = (rand() - 0.5) * cell;
        // Wobble min is fixed at 0.5; sizeVariety is the spread (was 1.0).
        const sizeWobble = 0.5 + rand() * sizeVariety;
        const rotation = rand() * Math.PI * 2;
        const sides = 3 + Math.floor(rand() * 4); // 3..6
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        const chipR = baseChip * sizeWobble;

        if (cx < -chipR || cx > width + chipR || cy < -chipR || cy > height + chipR) continue;
        if (chipR < 0.4) continue;

        ctx.fillStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        ctx.beginPath();
        for (let s = 0; s < sides; s++) {
          // Vertex jitter: base 0.7, spread = irregularity (was hardcoded 0.5 → range 0.7..1.2).
          const vertexJitter = 0.7 + rand() * irregularity;
          const ang = rotation + (s / sides) * Math.PI * 2;
          const r = chipR * vertexJitter;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
