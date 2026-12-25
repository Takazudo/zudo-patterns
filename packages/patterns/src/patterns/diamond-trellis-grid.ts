import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridCount', label: 'Grid Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'diamondSize', label: 'Diamond Size', min: 0.3, max: 0.8, step: 0.05, defaultValue: 0.5 },
  granularityParam(),
];

// scheme-mode: semantic
export const diamondTrellisGrid: PatternGenerator = {
  name: 'diamond-trellis-grid',
  displayName: 'Diamond Trellis Grid',
  description: 'Diamonds connected by thin lines forming a garden trellis lattice structure',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridCount = Math.round(getParam(options, paramDefs, 'gridCount'));
    const diamondSize = getParam(options, paramDefs, 'diamondSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridCount) * granularity;
    const half = cell * 0.5;
    const dHalf = half * diamondSize;

    // Consume rand unconditionally for 2 color picks
    const fillColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const lineColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.save();

    // Draw trellis connecting lines first
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.5;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + half;
        const cy = row * cell + oy + half;

        // Diagonal lines connecting to neighbors
        ctx.beginPath();
        ctx.moveTo(cx + dHalf, cy);
        ctx.lineTo(cx + half, cy - half + dHalf); // top-right neighbor
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx, cy + dHalf);
        ctx.lineTo(cx - half + dHalf, cy + half); // bottom-left neighbor
        ctx.stroke();
      }
    }

    // Draw diamonds on top
    ctx.fillStyle = fillColor;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + half;
        const cy = row * cell + oy + half;

        ctx.beginPath();
        ctx.moveTo(cx, cy - dHalf);
        ctx.lineTo(cx + dHalf, cy);
        ctx.lineTo(cx, cy + dHalf);
        ctx.lineTo(cx - dHalf, cy);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.restore();
  },
};
