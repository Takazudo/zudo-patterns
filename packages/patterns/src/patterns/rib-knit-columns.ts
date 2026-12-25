import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribCount',
    label: 'Rib Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    // Ratio of raised knit ribs to sunken purl gutters (k1p1, k2p2, ...).
    type: 'slider',
    key: 'knitRatio',
    label: 'Knit Ratio',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // Rounded-highlight strength on the raised rib.
    type: 'slider',
    key: 'roundDepth',
    label: 'Round Depth',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Rib knit — vertical alternating raised (knit) and sunken (purl) columns, the
 * stretchy cuff-and-collar stitch. Raised ribs carry a center highlight to read
 * as rounded; sunken gutters are a darker recess.
 */
// scheme-mode: semantic — bg + raised/sunken rib columns from fg pool
export const ribKnitColumns: PatternGenerator = {
  name: 'rib-knit-columns',
  displayName: 'Rib Knit Columns',
  description: 'Vertical alternating raised-knit and sunken-purl rib columns',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ribCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ribCount')));
    const knitRatio = getParam(options, paramDefs, 'knitRatio');
    const roundDepth = getParam(options, paramDefs, 'roundDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const colW = (width / ribCount) / granularity;
    const knitW = colW * knitRatio;

    const ribColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const gutterColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / colW) + 4;
    const { ox } = centeredGridOrigin(width, height, colW);

    for (let c = -2; c < cols; c++) {
      const x = c * colW + ox;
      if (x < -colW || x > width + colW) continue;

      // Sunken purl gutter fills the whole cell.
      ctx.fillStyle = gutterColor;
      ctx.fillRect(x, 0, colW, height);

      // Raised knit rib centered in the cell.
      const rx = x + (colW - knitW) / 2;
      ctx.fillStyle = ribColor;
      ctx.fillRect(rx, 0, knitW, height);

      // Center highlight band to round the rib.
      if (roundDepth > 0) {
        ctx.globalAlpha = roundDepth;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(rx + knitW * 0.35, 0, knitW * 0.18, height);
        ctx.globalAlpha = 1;
      }
    }
  },
};
