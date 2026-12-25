import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 26,
    max: 100,
    step: 1,
    defaultValue: 56,
  },
  {
    key: 'ringWidthRatio',
    label: 'Ring Width',
    type: 'slider',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.6,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Quartered Ring Pinwheel — a grid of thick rings, each split into four
 * quarter arcs that alternate fg colors, giving a pinwheel/segmented look.
 */
// scheme-mode: semantic — bg + quarter arcs from fg pool
export const quarteredRingPinwheel: PatternGenerator = {
  name: 'quartered-ring-pinwheel',
  displayName: 'Quartered Ring Pinwheel',
  description: 'Grid of thick rings split into alternating-color quarter arcs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const ringWidthRatio = getParam(options, paramDefs, 'ringWidthRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const outer = cell * 0.44;
    const ringWidth = Math.max(1, outer * ringWidthRatio);
    const mid = outer - ringWidth / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const offset = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        const spin = rand() * (Math.PI / 2);

        ctx.lineWidth = ringWidth;
        ctx.lineCap = 'butt';
        for (let q = 0; q < 4; q++) {
          const start = spin + (q * Math.PI) / 2;
          const end = start + Math.PI / 2;
          ctx.strokeStyle = fgColors[(offset + q) % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx, cy, mid, start, end);
          ctx.stroke();
        }
      }
    }
  },
};
