import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineCount',
    label: 'Lines Per Fan',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.2,
  },
  colorOffsetParam(),
];

const BASE_CELL = 80;

/**
 * deco-radiating-lines — half-circle fans of thin radiating lines, alternating
 * up/down across a grid. Each cell anchors a semicircular spray of thin spokes
 * from its baseline; alternating columns flip the fan to face the opposite way.
 */
// scheme-mode: semantic — bg from palette[0]; radiating spokes from fg pool
export const decoRadiatingLines: PatternGenerator = {
  name: 'deco-radiating-lines',
  displayName: 'Deco Radiating Lines',
  description: 'Alternating up/down half-circle fans of thin radiating lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(16, BASE_CELL * granularity);
    const lineCount = Math.max(4, Math.round(getParam(options, paramDefs, 'lineCount')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const reach = cell * 0.92;
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Alternate orientation: even cells fan up, odd cells fan down.
        const flip = (row + col) % 2 === 0;
        const ax = col * cell + cell / 2;
        const ay = flip ? row * cell + cell : row * cell;
        if (ax + reach < 0 || ax - reach > width || ay + reach < 0 || ay - reach > height) continue;
        const ci = wrapIndex(row + col + colorOffset + baseShift, fgColors.length);
        ctx.strokeStyle = fgColors[ci];
        // Sweep a half circle (PI to 2PI for up, 0 to PI for down).
        const a0 = flip ? Math.PI : 0;
        for (let i = 0; i <= lineCount; i++) {
          const a = a0 + (i / lineCount) * Math.PI;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(ax + Math.cos(a) * reach, ay + Math.sin(a) * reach);
          ctx.stroke();
        }
      }
    }
  },
};
