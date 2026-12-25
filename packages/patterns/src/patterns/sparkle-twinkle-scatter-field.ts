import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 26,
    step: 1,
    defaultValue: 13,
  },
  {
    type: 'slider',
    key: 'jitterRatio',
    label: 'Scatter Jitter',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Sparkle twinkle scatter field — a jittered scatter of four-point "sparkle"
 * glints (a slim vertical + horizontal needle pair, like a twinkle). Sizes and
 * positions vary per cell so the field reads as scattered glimmers, not a grid.
 */
// scheme-mode: semantic — bg + sparkle fills from fg pool
export const sparkleTwinkleScatterField: PatternGenerator = {
  name: 'sparkle-twinkle-scatter-field',
  displayName: 'Sparkle Twinkle Scatter Field',
  description: 'Jittered scatter of four-point sparkle glints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const jitterRatio = getParam(options, paramDefs, 'jitterRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const sparkle = (cx: number, cy: number, size: number) => {
      // a four-point glint — two tapered needles crossing at center
      const w = size * 0.16;
      ctx.beginPath();
      // vertical needle
      ctx.moveTo(cx, cy - size);
      ctx.lineTo(cx + w, cy);
      ctx.lineTo(cx, cy + size);
      ctx.lineTo(cx - w, cy);
      ctx.closePath();
      // horizontal needle
      ctx.moveTo(cx - size, cy);
      ctx.lineTo(cx, cy - w);
      ctx.lineTo(cx + size, cy);
      ctx.lineTo(cx, cy + w);
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * jitterRatio * 2;
        const jy = (rand() - 0.5) * cell * jitterRatio * 2;
        const sizeF = 0.28 + rand() * 0.22;
        const colorIndex = Math.floor(rand() * fgColors.length);

        const cx = col * cell + ox + cell / 2 + jx;
        const cy = row * cell + oy + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.fillStyle = fgColors[colorIndex % fgColors.length];
        sparkle(cx, cy, cell * sizeF);
      }
    }
  },
};
