import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'scallopDepth',
    label: 'Scallop Depth',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'scallopBand',
    label: 'Scallop Band Height',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.18,
  },
  colorOffsetParam(),
];

/**
 * Awning Stripes — bold, even vertical awning stripes finished with a subtle
 * scalloped bottom edge. Each stripe fills the canvas height, then a background-
 * colored scalloped arc is carved from the bottom of each stripe so the lower
 * margin reads as a classic shop-awning valance.
 */
// scheme-mode: semantic
export const awningStripes: PatternGenerator = {
  name: 'awning-stripes',
  displayName: 'Awning Stripes',
  description: 'Bold vertical awning stripes with a scalloped bottom edge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const scallopDepth = getParam(options, paramDefs, 'scallopDepth');
    const scallopBand = getParam(options, paramDefs, 'scallopBand');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const band = 46 / g;
    const colCount = Math.ceil(width / band) + 4;

    // Anchor column grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, band);

    // Scalloped valance sits in a band near the bottom of the canvas.
    const valanceH = height * scallopBand;
    const valanceTop = height - valanceH;
    const arcRadius = (band / 2) * (0.5 + scallopDepth * 0.5);

    // Pass 1: full-height stripes.
    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      // Consume rand unconditionally for stability (per-stripe seed draw).
      const jitter = rand();
      void jitter;
      ctx.fillStyle = fgColors[idx];
      ctx.fillRect(i * band + ox, 0, band + 1, height);
    }

    // Pass 2: paint bg over the valance band, then re-draw a rounded "tongue"
    // of each stripe hanging down into it to form the scalloped bottom edge.
    ctx.fillStyle = bg;
    ctx.fillRect(0, valanceTop, width, valanceH);

    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const x0 = i * band + ox;
      const cx = x0 + band / 2;
      // Tongue: rectangle top + rounded semicircle bottom.
      const tongueTop = valanceTop;
      const tongueRectH = Math.max(0, valanceH - arcRadius);
      ctx.fillRect(x0, tongueTop, band + 1, tongueRectH);
      ctx.beginPath();
      ctx.arc(cx, tongueTop + tongueRectH, band / 2, 0, Math.PI);
      ctx.closePath();
      ctx.fill();
    }
  },
};
