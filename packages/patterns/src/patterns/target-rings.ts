import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 20,
    max: 90,
    step: 1,
    defaultValue: 48,
  },
  {
    key: 'ringCount',
    label: 'Ring Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'lineWidthRatio',
    label: 'Line Width',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.45,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Target Rings — a grid of concentric-ring bullseye targets. Each cell
 * holds a stack of stroked circles plus a filled center dot.
 */
// scheme-mode: semantic
export const targetRings: PatternGenerator = {
  name: 'target-rings',
  displayName: 'Target Rings',
  description: 'Grid of concentric-ring bullseye targets',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const ringCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ringCount')));
    const lineWidthRatio = getParam(options, paramDefs, 'lineWidthRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const maxRadius = cell * 0.42;
    const ringStep = maxRadius / ringCount;
    const lineWidth = Math.max(1, ringStep * lineWidthRatio);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Per-target color offset, consumed unconditionally.
        const offset = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;

        ctx.lineWidth = lineWidth;
        for (let r = ringCount; r >= 1; r--) {
          const radius = r * ringStep;
          ctx.strokeStyle = fgColors[(offset + r) % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Center bullseye dot.
        ctx.fillStyle = fgColors[offset % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, ringStep * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
