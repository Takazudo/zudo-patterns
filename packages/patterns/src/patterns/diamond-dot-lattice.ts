import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dotCount', label: 'Dot Count', min: 8, max: 30, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.3 },
  granularityParam(),
];

// scheme-mode: indexed
export const diamondDotLattice: PatternGenerator = {
  name: 'diamond-dot-lattice',
  displayName: 'Diamond Dot Lattice',
  description: 'A regular grid of small diamonds at grid intersections, each with a seeded random color',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const dotCount = Math.round(getParam(options, paramDefs, 'dotCount'));
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / dotCount) * granularity;
    const dotHalf = cell * dotSize * 0.5;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.save();
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;

        // Pick a random color per dot (unconditionally consuming rand)
        const colorIdx = Math.floor(rand() * fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[colorIdx];

        // Skip if completely off canvas
        if (cx + dotHalf < 0 || cx - dotHalf > width || cy + dotHalf < 0 || cy - dotHalf > height) continue;

        ctx.beginPath();
        ctx.moveTo(cx, cy - dotHalf);
        ctx.lineTo(cx + dotHalf, cy);
        ctx.lineTo(cx, cy + dotHalf);
        ctx.lineTo(cx - dotHalf, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
