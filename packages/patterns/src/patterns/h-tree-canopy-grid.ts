import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 6,
    modulationProfile: 'structural',
  },
  {
    key: 'tilesPerSide',
    label: 'Tiles Per Side',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'shrink',
    label: 'Shrink Ratio',
    type: 'slider',
    min: 0.5,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.7071,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 10;

// scheme-mode: indexed — recursion level chooses the fg color band per H-bar
export const hTreeCanopyGrid: PatternGenerator = {
  name: 'h-tree-canopy-grid',
  displayName: 'H-Tree Canopy Grid',
  description: 'A grid of H-tree fractals — each H spawning four smaller H bars at its tips into a dense canopy',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const shrink = getParam(options, paramDefs, 'shrink');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      1,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );

    ctx.lineCap = 'round';
    const baseWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    const colorBase = Math.floor(colorStart);

    const drawH = (
      cx: number,
      cy: number,
      halfW: number,
      level: number,
    ): void => {
      const halfH = halfW; // square H proportions
      ctx.strokeStyle = fgColors[(colorBase + (depth - level)) % fgColors.length];
      ctx.lineWidth = Math.max(0.4, baseWidth * Math.pow(0.85, depth - level));
      // Two vertical bars + the horizontal crossbar = the "H".
      ctx.beginPath();
      ctx.moveTo(cx - halfW, cy - halfH);
      ctx.lineTo(cx - halfW, cy + halfH);
      ctx.moveTo(cx + halfW, cy - halfH);
      ctx.lineTo(cx + halfW, cy + halfH);
      ctx.moveTo(cx - halfW, cy);
      ctx.lineTo(cx + halfW, cy);
      ctx.stroke();
      if (level <= 0) return;
      const nh = halfW * shrink;
      // Four children centered on the four tips of this H.
      drawH(cx - halfW, cy - halfH, nh, level - 1);
      drawH(cx - halfW, cy + halfH, nh, level - 1);
      drawH(cx + halfW, cy - halfH, nh, level - 1);
      drawH(cx + halfW, cy + halfH, nh, level - 1);
    };

    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        const cx = (tx + 0.5) * tileW;
        const cy = (ty + 0.5) * tileH;
        const half = Math.min(tileW, tileH) * 0.28;
        drawH(cx, cy, half, depth);
      }
    }
  },
};
