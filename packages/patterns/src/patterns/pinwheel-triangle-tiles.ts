import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileCount', label: 'Tile Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  granularityParam(),
];

// scheme-mode: semantic
export const pinwheelTriangleTiles: PatternGenerator = {
  name: 'pinwheel-triangle-tiles',
  displayName: 'Pinwheel Triangle Tiles',
  description: 'Groups of 4 right-triangles arranged pinwheel-style around each grid cell center',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const tileCount = Math.round(getParam(options, paramDefs, 'tileCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / tileCount) * granularity;
    const half = cell * 0.5;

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
        const cx = col * cell + ox + half;
        const cy = row * cell + oy + half;
        const x0 = cx - half;
        const y0 = cy - half;
        const x1 = cx + half;
        const y1 = cy + half;

        // Top triangle (pointing up, rotated pinwheel arm 0)
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x0, y0);
        ctx.lineTo(x1, y0);
        ctx.closePath();
        ctx.fillStyle = colors[0];
        ctx.fill();

        // Right triangle (arm 1)
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x1, y0);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fillStyle = colors[1];
        ctx.fill();

        // Bottom triangle (arm 2)
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x0, y1);
        ctx.closePath();
        ctx.fillStyle = colors[2];
        ctx.fill();

        // Left triangle (arm 3)
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x0, y1);
        ctx.lineTo(x0, y0);
        ctx.closePath();
        ctx.fillStyle = colors[3];
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
