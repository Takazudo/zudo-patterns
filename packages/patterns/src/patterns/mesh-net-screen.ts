import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'divisions',
    label: 'Mesh Density',
    min: 10,
    max: 48,
    step: 1,
    defaultValue: 26,
  },
  {
    type: 'slider',
    key: 'threadWidth',
    label: 'Thread Width',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'threadAlpha',
    label: 'Thread Opacity',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
];

/**
 * Mesh net screen — a fine semi-transparent woven net of crossing threads, evoking
 * a screen mesh / fly-net. Two thread colors with alpha give an overlapping weave.
 */
// scheme-mode: semantic
export const meshNetScreen: PatternGenerator = {
  name: 'mesh-net-screen',
  displayName: 'Mesh Net Screen',
  description: 'Fine semi-transparent crossing threads forming a screen-mesh net',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const threadWidth = getParam(options, paramDefs, 'threadWidth');
    const threadAlpha = getParam(options, paramDefs, 'threadAlpha');

    const cell = Math.max(width, height) / (divisions * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Unconditional seed pick for warp vs weft thread colors.
    const pick = Math.floor(rand() * fgColors.length);
    const warp = withAlpha(fgColors[pick % fgColors.length], threadAlpha);
    const weft = withAlpha(fgColors[(pick + 2) % fgColors.length] ?? fgColors[pick % fgColors.length], threadAlpha);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.setLineDash([]);
    ctx.lineWidth = threadWidth;

    ctx.strokeStyle = weft;
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.strokeStyle = warp;
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
  },
};
