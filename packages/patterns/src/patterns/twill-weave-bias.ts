import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadCount',
    label: 'Thread Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    // Number of warp threads the weft floats over before stepping (2/2, 3/1, etc.)
    type: 'slider',
    key: 'floatLength',
    label: 'Float Length',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'gapRatio',
    label: 'Thread Gap',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * Twill weave — the diagonal-rib weave (think denim). The weft floats over N
 * warp threads then steps by one each row, producing the characteristic 45°
 * wales. Over-floats use one color, the background warp another.
 */
// scheme-mode: semantic — bg + diagonal twill wales from fg pool
export const twillWeaveBias: PatternGenerator = {
  name: 'twill-weave-bias',
  displayName: 'Twill Weave Bias',
  description: 'Diagonal-rib twill weave with stepped weft floats',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const threadCount = Math.max(2, Math.round(getParam(options, paramDefs, 'threadCount')));
    const floatLength = Math.max(2, Math.round(getParam(options, paramDefs, 'floatLength')));
    const gapRatio = getParam(options, paramDefs, 'gapRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / threadCount / granularity;
    const gap = cell * gapRatio;
    const drawn = cell - gap;

    const overColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const underColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const period = floatLength + 1;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Twill draft: shift the over-float window diagonally by one per row.
        const phase = ((col - row) % period + period) % period;
        const over = phase < floatLength;
        ctx.fillStyle = over ? overColor : underColor;
        ctx.fillRect(x + gap / 2, y + gap / 2, drawn, drawn);
      }
    }
  },
};
