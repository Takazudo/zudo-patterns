import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'coinSize',
    label: 'Coin Size',
    min: 16,
    max: 80,
    step: 2,
    defaultValue: 34,
  },
  {
    type: 'slider',
    key: 'rimWidth',
    label: 'Rim Width',
    min: 0.05,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Coin row stack — rows of overlapping coins (filled discs with a darker rim),
 * each row offset like a stacked roll of coins. Disc faces drawn left-to-right
 * so each coin overlaps the previous, giving a layered metallic stack look.
 */
// scheme-mode: semantic — bg + coin face colors from fg pool
export const coinRowStack: PatternGenerator = {
  name: 'coin-row-stack',
  displayName: 'Coin Row Stack',
  description: 'Rows of overlapping rimmed coins stacked like rolls of currency',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const coinSize = getParam(options, paramDefs, 'coinSize') / granularity;
    const rimWidth = getParam(options, paramDefs, 'rimWidth');

    const radius = coinSize / 2;
    const overlap = coinSize * 0.55;
    const rowH = coinSize * 0.9;

    const cols = Math.ceil(width / overlap) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    for (let row = -2; row < rows; row++) {
      const rowOffset = (row & 1) * (overlap / 2);
      for (let col = -2; col < cols; col++) {
        const cx = col * overlap + rowOffset;
        const cy = (row + 0.5) * rowH;

        const colorPick = Math.floor(rand() * fgColors.length);

        if (cx < -coinSize || cx > width + coinSize || cy < -coinSize || cy > height + coinSize) {
          continue;
        }

        const face = fgColors[colorPick % fgColors.length];
        // Outer rim (darker), then inner face for a struck-coin look.
        ctx.fillStyle = darken(face, 0.35);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = face;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * (1 - rimWidth), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
