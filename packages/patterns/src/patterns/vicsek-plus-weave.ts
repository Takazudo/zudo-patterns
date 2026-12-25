import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 3,
    modulationProfile: 'structural',
  },
  {
    key: 'tilesPerSide',
    label: 'Tiles Per Side',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'gap',
    label: 'Cell Gap',
    type: 'slider',
    min: 0,
    max: 0.25,
    step: 0.02,
    defaultValue: 0.04,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 5;

// scheme-mode: indexed — recursion level chooses fg color band per surviving cell
export const vicsekPlusWeave: PatternGenerator = {
  name: 'vicsek-plus-weave',
  displayName: 'Vicsek Plus Weave',
  description: 'A woven grid of Vicsek fractals — recursive plus-shaped 3×3 subdivisions keeping the cross cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const gap = getParam(options, paramDefs, 'gap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      1,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );

    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    const margin = Math.min(tileW, tileH) * 0.04;
    const colorBase = Math.floor(colorStart);

    const drawVicsek = (
      x: number,
      y: number,
      w: number,
      h: number,
      level: number,
      tileIdx: number,
    ): void => {
      if (level === 0) {
        const g = Math.min(w, h) * gap;
        ctx.fillStyle = fgColors[(colorBase + depth + tileIdx) % fgColors.length];
        ctx.fillRect(x + g, y + g, Math.max(0.5, w - 2 * g), Math.max(0.5, h - 2 * g));
        return;
      }
      const cw = w / 3;
      const ch = h / 3;
      // Keep only the plus/cross cells: center + 4 edge-midpoints.
      const keep = [
        [1, 0],
        [0, 1],
        [1, 1],
        [2, 1],
        [1, 2],
      ];
      for (const [c, r] of keep) {
        drawVicsek(x + c * cw, y + r * ch, cw, ch, level - 1, tileIdx);
      }
    };

    let tileIdx = 0;
    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        drawVicsek(
          tx * tileW + margin,
          ty * tileH + margin,
          tileW - 2 * margin,
          tileH - 2 * margin,
          depth,
          tileIdx,
        );
        tileIdx++;
      }
    }
  },
};
