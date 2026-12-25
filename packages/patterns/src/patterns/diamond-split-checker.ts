import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 6, max: 20, step: 1, defaultValue: 10 },
  granularityParam(),
];

// scheme-mode: semantic
export const diamondSplitChecker: PatternGenerator = {
  name: 'diamond-split-checker',
  displayName: 'Diamond Split Checker',
  description: 'A checkerboard where each cell is split diagonally into two triangles creating a kaleidoscope-like mosaic',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / cellCount) * granularity;

    // Consume rand unconditionally for 4 color picks
    const colors = [
      fgColors[Math.floor(rand() * fgColors.length) % fgColors.length],
      fgColors[Math.floor(rand() * fgColors.length) % fgColors.length],
      fgColors[Math.floor(rand() * fgColors.length) % fgColors.length],
      fgColors[Math.floor(rand() * fgColors.length) % fgColors.length],
    ];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.save();
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        // Alternate split direction by cell parity
        const parity = ((col + row) % 2 + 2) % 2;

        if (parity === 0) {
          // Split top-left to bottom-right
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y);
          ctx.lineTo(x, y + cell);
          ctx.closePath();
          ctx.fillStyle = colors[0];
          ctx.fill();

          ctx.beginPath();
          ctx.moveTo(x + cell, y);
          ctx.lineTo(x + cell, y + cell);
          ctx.lineTo(x, y + cell);
          ctx.closePath();
          ctx.fillStyle = colors[1];
          ctx.fill();
        } else {
          // Split top-right to bottom-left
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y);
          ctx.lineTo(x + cell, y + cell);
          ctx.closePath();
          ctx.fillStyle = colors[2];
          ctx.fill();

          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y + cell);
          ctx.lineTo(x, y + cell);
          ctx.closePath();
          ctx.fillStyle = colors[3];
          ctx.fill();
        }
      }
    }
    ctx.restore();
  },
};
