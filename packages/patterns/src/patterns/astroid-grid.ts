import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineCount',
    label: 'Envelope Lines',
    min: 10,
    max: 60,
    step: 2,
    defaultValue: 28,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1,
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

// scheme-mode: semantic
export const astroidGrid: PatternGenerator = {
  name: 'astroid-grid',
  displayName: 'Astroid Star Grid',
  description:
    'Four-cusped hypocycloid stars repeated across the canvas, their pinched concave arms drawn as the envelope of a sliding ladder of straight chords.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineCountParam = Math.round(getParam(options, paramDefs, 'lineCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cellSize = (Math.min(width, height) / 5) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + cellSize / 2 + ox;
        const cy = row * cellSize + cellSize / 2 + oy;

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) continue;

        const colorIdx = Math.abs(row * cols + col) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx];

        const r = cellSize * 0.48;

        // Draw astroid as envelope of a sliding chord (ladder method)
        // Each chord connects (r*cos(t), 0) to (0, r*sin(t))
        ctx.beginPath();
        for (let i = 0; i <= lineCountParam; i++) {
          const t = (i / lineCountParam) * Math.PI * 2;
          const x1 = cx + r * Math.cos(t);
          const y1 = cy;
          const x2 = cx;
          const y2 = cy + r * Math.sin(t);
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
        }
        ctx.stroke();
      }
    }
  },
};
