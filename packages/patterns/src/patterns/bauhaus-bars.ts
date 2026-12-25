import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandCount',
    label: 'Band Count',
    type: 'slider',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'blockDensity',
    label: 'Block Density',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies band count.
  granularityParam(),
];

// scheme-mode: indexed
export const bauhausBars: PatternGenerator = {
  name: 'bauhaus-bars',
  displayName: 'Bauhaus Color Bars',
  description: 'Stacked horizontal bands interrupted by primary-coloured rectangles and quarter-circle accents, the rational Bauhaus grid of weight, balance, and pure hue.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.max(3, Math.round(getParam(options, paramDefs, 'bandCount') * granularity));
    const blockDensity = getParam(options, paramDefs, 'blockDensity');

    const bandHeight = height / bandCount;

    for (let b = 0; b < bandCount; b++) {
      const y = b * bandHeight;
      const colorIdx = b % fgColors.length;

      // Band background — alternate between bg and fgColors
      const useFgBand = rand() < 0.4;
      if (useFgBand) {
        ctx.fillStyle = fgColors[colorIdx];
      } else {
        ctx.fillStyle = bg;
        // consume rand() unconditionally
      }
      ctx.fillRect(0, y, width, bandHeight);

      // Embedded color block within the band
      const hasBlock = rand() < blockDensity;
      if (hasBlock) {
        const blockColorIdx = Math.floor(rand() * fgColors.length);
        const blockW = width * (0.15 + rand() * 0.35);
        const blockX = rand() * (width - blockW);
        ctx.fillStyle = fgColors[blockColorIdx];
        ctx.fillRect(blockX, y, blockW, bandHeight);
      } else {
        rand(); // consume unconditionally
        rand();
      }

      // Quarter-circle accent at a corner
      const hasArc = rand() < 0.35;
      if (hasArc) {
        const arcColorIdx = Math.floor(rand() * fgColors.length);
        const corner = Math.floor(rand() * 4);
        const r = bandHeight * (0.5 + rand() * 0.5);

        ctx.fillStyle = fgColors[arcColorIdx];
        ctx.beginPath();

        let ax = 0;
        let ay = 0;
        let startAngle = 0;

        if (corner === 0) { ax = 0; ay = y; startAngle = 0; }
        else if (corner === 1) { ax = width; ay = y; startAngle = Math.PI / 2; }
        else if (corner === 2) { ax = width; ay = y + bandHeight; startAngle = Math.PI; }
        else { ax = 0; ay = y + bandHeight; startAngle = -Math.PI / 2; }

        ctx.moveTo(ax, ay);
        ctx.arc(ax, ay, r, startAngle, startAngle + Math.PI / 2);
        ctx.closePath();
        ctx.fill();
      } else {
        rand(); // consume unconditionally
        rand();
        rand();
      }
    }
  },
};
