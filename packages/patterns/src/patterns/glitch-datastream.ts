import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'glitchStrength',
    label: 'Glitch Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
];

// scheme-mode: indexed
export const glitchDatastream: PatternGenerator = {
  name: 'glitch-datastream',
  displayName: 'Glitch Datastream',
  description: 'Columns of streaming data blocks corrupted by glitch offsets, rows of bit-cells shearing sideways with displaced colour channels in a datamosh cascade.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') * granularity;
    const glitchStrength = getParam(options, paramDefs, 'glitchStrength');

    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Pre-generate row shear offsets (consume rand unconditionally)
    const rowShear: number[] = [];
    for (let row = 0; row < rows + 2; row++) {
      const shear = (rand() - 0.5) * cellSize * glitchStrength * 4;
      rowShear.push(shear);
    }

    // Draw grid of bit-cells with per-row shear and indexed colors
    for (let row = -1; row < rows; row++) {
      const shear = rowShear[row + 1] ?? 0;
      const y = row * cellSize + oy;

      if (y + cellSize < 0 || y > height + cellSize) continue;

      for (let col = -1; col < cols; col++) {
        const x = col * cellSize + ox + shear;

        if (x + cellSize < 0 || x > width + cellSize) continue;

        // Index color by position + channel offset
        const colorIdx = (col + row * 3) & 0x7;
        const color = fgColors[colorIdx % fgColors.length];

        ctx.fillStyle = color;
        ctx.fillRect(x, y, cellSize - 1, cellSize - 1);

        // Glitch "channel shift" stripe on some rows
        if (rand() < glitchStrength * 0.3) {
          const shiftColor = fgColors[(colorIdx + 2) % fgColors.length];
          ctx.fillStyle = shiftColor;
          ctx.globalAlpha = 0.6;
          ctx.fillRect(x + cellSize * 0.3, y, cellSize * 0.4, cellSize - 1);
          ctx.globalAlpha = 1;
        }
      }
    }

    // Add scanline-style corruption strips
    const numGlitchBands = Math.max(2, Math.round(glitchStrength * 6));
    for (let g = 0; g < numGlitchBands; g++) {
      const bandY = rand() * height;
      const bandH = rand() * cellSize * 2 + cellSize * 0.5;
      const xOffset = (rand() - 0.5) * cellSize * glitchStrength * 8;
      const glitchColor = fgColors[Math.floor(rand() * fgColors.length)];

      ctx.fillStyle = glitchColor;
      ctx.globalAlpha = 0.4;
      ctx.fillRect(xOffset, bandY, width, bandH);
      ctx.globalAlpha = 1;
    }
  },
};
