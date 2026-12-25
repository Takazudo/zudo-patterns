import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'facetContrast',
    label: 'Facet Contrast',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  {
    // Band width in px at granularity=1 (hardcoded-const was 26).
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 10,
    max: 60,
    step: 2,
    defaultValue: 26,
  },
  colorOffsetParam(),
];

/**
 * Ribbon Fold — vertical stripes shaded as a continuously folded ribbon.
 * Each stripe is split into a light facet and a dark facet, alternating per
 * stripe so the band reads as a zig-zag folded paper ribbon catching light.
 */
// scheme-mode: semantic
export const ribbonFold: PatternGenerator = {
  name: 'ribbon-fold',
  displayName: 'Ribbon Fold',
  description: 'Stripes with a folded-ribbon light/dark facet illusion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const facetContrast = getParam(options, paramDefs, 'facetContrast');
    const bandWidthBase = getParam(options, paramDefs, 'bandWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const band = bandWidthBase / granularity;
    const colCount = Math.ceil(width / band) + 4;

    // Anchor column grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, band);

    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      const base = fgColors[idx];
      // Consume rand unconditionally for stability.
      const flip = rand() < 0.5;
      const x = i * band + ox;
      const half = band / 2;

      const lightCol = lighten(base, facetContrast);
      const darkCol = darken(base, 1 - facetContrast);

      // Two facets per band; flip orientation to vary the fold direction.
      ctx.fillStyle = flip ? darkCol : lightCol;
      ctx.fillRect(x, 0, half, height);
      ctx.fillStyle = flip ? lightCol : darkCol;
      ctx.fillRect(x + half, 0, band - half, height);
    }
  },
};
