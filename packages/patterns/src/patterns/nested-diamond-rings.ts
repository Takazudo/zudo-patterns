import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'ringCount', label: 'Ring Count', min: 2, max: 7, step: 1, defaultValue: 4 },
  granularityParam(),
];

// scheme-mode: semantic
export const nestedDiamondRings: PatternGenerator = {
  name: 'nested-diamond-rings',
  displayName: 'Nested Diamond Rings',
  description: 'Concentric diamond outlines drawn around each grid cell creating a bullseye pattern',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const half = cell * 0.5;

    // Consume rand unconditionally for color picks (one per ring)
    const ringColors: string[] = [];
    for (let r = 0; r < ringCount; r++) {
      ringColors.push(fgColors[Math.floor(rand() * fgColors.length) % fgColors.length]);
    }

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.save();
    ctx.lineWidth = 1.5;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + half;
        const cy = row * cell + oy + half;

        for (let r = ringCount; r >= 1; r--) {
          const scale = (r / ringCount) * half;
          ctx.beginPath();
          ctx.moveTo(cx, cy - scale);
          ctx.lineTo(cx + scale, cy);
          ctx.lineTo(cx, cy + scale);
          ctx.lineTo(cx - scale, cy);
          ctx.closePath();
          ctx.strokeStyle = ringColors[(r - 1) % ringColors.length];
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  },
};
