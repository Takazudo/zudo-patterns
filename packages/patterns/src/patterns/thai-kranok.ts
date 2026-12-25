import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'columns',
    label: 'Columns',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'flameCurl',
    label: 'Flame Curl',
    type: 'slider',
    min: 0.3,
    max: 1.3,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Thai kranok — repeating flame-tendril motif. Each tile holds a kranok flame:
 * a tapering tongue that curls to one side with a smaller inner flame, rows
 * alternate flame direction for the interlocking Thai gilt-lacquer rhythm.
 */
// scheme-mode: semantic — bg + flame body/inner colors from fg pool
export const thaiKranok: PatternGenerator = {
  name: 'thai-kranok',
  displayName: 'Thai Kranok',
  description: 'Thai kranok flame-tendril repeating motif',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columns = Math.max(1, Math.round(getParam(options, paramDefs, 'columns')));
    const curl = getParam(options, paramDefs, 'flameCurl');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = width / columns / granularity;
    const cellH = cell * 1.25;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cellH) + 4;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cellH);

    const flame = (cx: number, cy: number, s: number, dir: number, color: string): void => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(dir, 1);
      ctx.fillStyle = color;
      ctx.beginPath();
      // Tapering flame tongue curling to the right, then back to base.
      ctx.moveTo(0, s * 0.6);
      ctx.bezierCurveTo(s * 0.5, s * 0.45, s * (0.4 + curl * 0.3), -s * 0.1, s * 0.1, -s * 0.55);
      ctx.bezierCurveTo(-s * 0.02, -s * 0.7, -s * 0.18, -s * 0.6, -s * 0.16, -s * 0.4);
      ctx.bezierCurveTo(-s * 0.12, -s * 0.2, -s * 0.4, s * 0.1, 0, s * 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cellH + cellH / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cellH || cy > height + cellH) continue;

        const ci = Math.floor(rand() * fgColors.length);
        const body = fgColors[(ci + colorOffset) % fgColors.length];
        const inner = fgColors[(ci + colorOffset + 3) % fgColors.length];
        const dir = row % 2 === 0 ? 1 : -1;
        const s = cell * 0.8;

        flame(cx, cy, s, dir, body);
        flame(cx, cy, s * 0.5, dir, withAlpha(inner, 0.9));
      }
    }
  },
};
