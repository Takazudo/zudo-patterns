import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 12,
    max: 64,
    step: 1,
    defaultValue: 32,
  },
  {
    type: 'slider',
    key: 'scallopDepth',
    label: 'Scallop Depth',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * Awning Canopy Stripes — wide bold vertical bands like a shop awning, with a
 * scalloped bottom valance. Bands alternate between two foreground colors.
 */
// scheme-mode: semantic — bg + bold awning band colors from fg pool
export const awningCanopyStripes: PatternGenerator = {
  name: 'awning-canopy-stripes',
  displayName: 'Awning Canopy Stripes',
  description: 'Wide bold vertical awning bands with a scalloped valance',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const scallopDepth = getParam(options, paramDefs, 'scallopDepth');
    const offset = Math.floor(rand() * fgColors.length);

    const valanceH = height * scallopDepth;
    const bodyH = height - valanceH;
    const cols = Math.ceil(width / bandWidth) + 4;
    for (let i = -2; i < cols; i++) {
      const x = i * bandWidth;
      ctx.fillStyle = fgColors[wrapIndex(i + offset, fgColors.length)];
      // Straight band body.
      ctx.fillRect(x, 0, bandWidth + 1, bodyH);
      // Scalloped valance: a downward semicircle tongue per band.
      if (valanceH > 0) {
        ctx.beginPath();
        ctx.moveTo(x, bodyH);
        ctx.lineTo(x + bandWidth, bodyH);
        ctx.arc(x + bandWidth / 2, bodyH, bandWidth / 2, 0, Math.PI);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
