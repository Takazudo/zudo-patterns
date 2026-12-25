import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'brickRatio',
    label: 'Brick Aspect Ratio',
    min: 1.2,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
];

/**
 * Stack-bond brick — a stacked (jack-on-jack) masonry bond where every course
 * sits directly above the one below, forming continuous vertical grout joints.
 * A clean, modernist tile-wall look contrasted with the offset running bond.
 */
// scheme-mode: semantic — bg = grout, fgColors = brick tints
export const stackBondBrick: PatternGenerator = {
  name: 'stack-bond-brick',
  displayName: 'Stack Bond Brick',
  description: 'Stacked brick courses with aligned vertical grout joints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const brickRatio = getParam(options, paramDefs, 'brickRatio');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');

    const brickH = Math.max(6, height / 12 / granularity);
    const brickW = brickH * brickRatio;

    const { ox, oy } = centeredGridOrigin(width, height, brickH);
    const rows = Math.ceil(height / brickH) + 4;
    const cols = Math.ceil(width / brickW) + 4;

    for (let row = -2; row < rows; row++) {
      const y = row * brickH + oy;
      for (let col = -2; col < cols; col++) {
        const x = col * brickW + ox;
        const tint = rand();
        if (x > width + brickW || y > height + brickH) continue;
        const base = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        ctx.fillStyle = darken(base, 0.85 + tint * 0.25);
        ctx.fillRect(
          x + groutWidth / 2,
          y + groutWidth / 2,
          brickW - groutWidth,
          brickH - groutWidth,
        );
      }
    }
  },
};
