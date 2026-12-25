import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 4,
    modulationProfile: 'structural',
  },
  {
    key: 'tilesPerSide',
    label: 'Tiles Per Side',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  {
    key: 'shrink',
    label: 'Shrink Ratio',
    type: 'slider',
    min: 0.2,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.33,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 6;

// scheme-mode: indexed — recursion level chooses the fg color band of each dust square
export const cantorGridDust: PatternGenerator = {
  name: 'cantor-grid-dust',
  displayName: 'Cantor Grid Dust',
  description: 'A 2D Cantor dust — squares recursively split into corner copies, leaving a scattered fractal grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const shrink = getParam(options, paramDefs, 'shrink');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      1,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );

    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    const margin = Math.min(tileW, tileH) * 0.05;
    const colorBase = Math.floor(colorStart);

    const drawDust = (
      x: number,
      y: number,
      w: number,
      h: number,
      level: number,
    ): void => {
      if (level === 0) {
        ctx.fillStyle = fgColors[(colorBase + depth) % fgColors.length];
        ctx.fillRect(x, y, Math.max(0.5, w), Math.max(0.5, h));
        return;
      }
      const cw = w * shrink;
      const ch = h * shrink;
      // Four corner copies — the classic Cantor dust IFS.
      drawDust(x, y, cw, ch, level - 1);
      drawDust(x + w - cw, y, cw, ch, level - 1);
      drawDust(x, y + h - ch, cw, ch, level - 1);
      drawDust(x + w - cw, y + h - ch, cw, ch, level - 1);
    };

    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        drawDust(
          tx * tileW + margin,
          ty * tileH + margin,
          tileW - 2 * margin,
          tileH - 2 * margin,
          depth,
        );
      }
    }
  },
};
