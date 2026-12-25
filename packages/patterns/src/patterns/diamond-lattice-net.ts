import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineCount', label: 'Line Count', min: 6, max: 24, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'strokeWidth', label: 'Stroke Width', min: 0.5, max: 4, step: 0.1, defaultValue: 1.5 },
  granularityParam(),
];

// scheme-mode: minimal-2
export const diamondLatticeNet: PatternGenerator = {
  name: 'diamond-lattice-net',
  displayName: 'Diamond Lattice Net',
  description: 'A grid of diamonds drawn as outlines creating a net or mesh pattern',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / lineCount) * granularity;
    const halfCell = cell * 0.5;

    // Consume rand unconditionally
    const colorIdx = Math.floor(rand() * fgColors.length) % fgColors.length;
    const strokeColor = fgColors[colorIdx];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;

        ctx.beginPath();
        ctx.moveTo(cx, cy - halfCell);
        ctx.lineTo(cx + halfCell, cy);
        ctx.lineTo(cx, cy + halfCell);
        ctx.lineTo(cx - halfCell, cy);
        ctx.closePath();
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
