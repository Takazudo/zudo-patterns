import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'apexCount',
    label: 'Apex Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Double Zigzag Twin — each band carries two parallel zigzag lines.
 *
 * Per row a primary zigzag and a tightly offset twin are stroked together, so
 * the texture reads as paired tracks running in lockstep across the canvas.
 */
// scheme-mode: semantic — bg + twin zigzag stroke colors from fg pool
export const doubleZigzagTwin: PatternGenerator = {
  name: 'double-zigzag-twin',
  displayName: 'Double Zigzag Twin',
  description: 'Paired parallel zigzag lines running together per band',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const apexCount = Math.max(2, Math.round(getParam(options, paramDefs, 'apexCount')));
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) / granularity;
    const segW = width / apexCount;
    const amp = rowH * 0.4;
    const twinGap = rowH * 0.22;

    const rows = Math.ceil(height / rowH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, rowH * lineWidthFrac);

    const drawZig = (cy: number): void => {
      ctx.beginPath();
      ctx.moveTo(-segW, cy + amp);
      for (let a = -1; a <= apexCount; a++) {
        ctx.lineTo((a + 0.5) * segW, cy - amp);
        ctx.lineTo((a + 1) * segW, cy + amp);
      }
      ctx.stroke();
    };

    for (let row = -2; row < rows; row++) {
      const cy = row * rowH + rowH / 2;
      ctx.strokeStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      drawZig(cy - twinGap);
      drawZig(cy + twinGap);
    }
  },
};
