import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'blockSize', label: 'Block Size (Granularity)', type: 'slider', min: 14, max: 80, step: 2, defaultValue: 36 },
  { key: 'roadWidth', label: 'Road Width', type: 'slider', min: 2, max: 14, step: 1, defaultValue: 6 },
  { key: 'avenueEvery', label: 'Avenue Every', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 4 },
  { key: 'lotJitter', label: 'Lot Jitter', type: 'slider', min: 0, max: 0.5, step: 0.05, defaultValue: 0.2, advanced: true },
];

/**
 * Street Block Grid — a city street map: gridded blocks separated by thin
 * streets, with bolder avenues every Nth line. Each block is filled as a
 * built lot with slight per-lot size jitter.
 */
// scheme-mode: semantic — bg = road/ground, blocks + avenues from fg pool
export const streetBlockGrid: PatternGenerator = {
  name: 'street-block-grid',
  displayName: 'Street Block Grid',
  description: 'City street map of gridded blocks with bold avenues',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    // A-type-ish: blockSize folds zoom; relabelled as granularity control.
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const roadWidth = getParam(options, paramDefs, 'roadWidth');
    const avenueEvery = Math.max(2, Math.round(getParam(options, paramDefs, 'avenueEvery')));
    const lotJitter = getParam(options, paramDefs, 'lotJitter');

    const cell = blockSize + roadWidth;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const bx = col * cell + ox + roadWidth / 2;
        const by = row * cell + oy + roadWidth / 2;
        if (bx > width + cell || by > height + cell || bx < -cell || by < -cell) continue;

        const jx = (rand() * 2 - 1) * lotJitter * blockSize;
        const jy = (rand() * 2 - 1) * lotJitter * blockSize;
        const ci = (Math.abs(col) * 3 + Math.abs(row) * 7) % fgColors.length;
        ctx.fillStyle = fgColors[ci];
        ctx.fillRect(bx, by, blockSize + jx, blockSize + jy);
      }
    }

    // Avenues — thicker accent lines every Nth grid line.
    ctx.strokeStyle = fgColors[(fgColors.length - 1)];
    ctx.lineWidth = roadWidth * 1.6;
    ctx.beginPath();
    for (let col = -2; col < cols; col++) {
      if (col % avenueEvery !== 0) continue;
      const x = col * cell + ox;
      ctx.moveTo(x, 0); ctx.lineTo(x, height);
    }
    for (let row = -2; row < rows; row++) {
      if (row % avenueEvery !== 0) continue;
      const y = row * cell + oy;
      ctx.moveTo(0, y); ctx.lineTo(width, y);
    }
    ctx.stroke();
  },
};
