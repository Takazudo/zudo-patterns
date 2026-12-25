import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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
 * Smith Truchet Weave — The two-arc Smith Truchet tile placed at random rotations
 * so quarter-circles join into smooth meandering loops and islands across the whole field.
 */
// scheme-mode: minimal-2
export const smithTruchet: PatternGenerator = {
  name: 'smith-truchet',
  displayName: 'Smith Truchet Weave',
  description: 'The two-arc Smith Truchet tile placed at random rotations so quarter-circles join into smooth meandering loops and islands across the whole field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = (Math.min(width, height) / 10) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    const lineColor = fgColors[0];
    const lineWidth = Math.max(1, tileSize * 0.1);

    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tileSize + ox;
        const y = row * tileSize + oy;

        if (
          x + tileSize < 0 || x > width + tileSize ||
          y + tileSize < 0 || y > height + tileSize
        ) continue;

        // Smith Truchet: 2 quarter-circle arcs per tile
        // Two orientations: arcs connect (top-left + bottom-right) or (top-right + bottom-left)
        const orientation = rand() < 0.5;
        const r = tileSize / 2;

        if (orientation) {
          // Arc from top-left corner (TL): sweeps 0 to PI/2
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI / 2);
          ctx.stroke();
          // Arc from bottom-right corner (BR): sweeps PI to 3PI/2
          ctx.beginPath();
          ctx.arc(x + tileSize, y + tileSize, r, Math.PI, Math.PI * 1.5);
          ctx.stroke();
        } else {
          // Arc from top-right corner (TR): sweeps PI/2 to PI
          ctx.beginPath();
          ctx.arc(x + tileSize, y, r, Math.PI / 2, Math.PI);
          ctx.stroke();
          // Arc from bottom-left corner (BL): sweeps 3PI/2 to 2PI
          ctx.beginPath();
          ctx.arc(x, y + tileSize, r, Math.PI * 1.5, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  },
};
