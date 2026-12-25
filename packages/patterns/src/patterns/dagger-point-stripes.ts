import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'pointCount',
    label: 'Point Count',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'sharpness',
    label: 'Sharpness',
    min: 1,
    max: 3,
    step: 0.05,
    defaultValue: 1.8,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Dagger Point Stripes — rows of sharp downward dagger/triangle points.
 *
 * Each band is a run of tall narrow triangles whose tips reach into the band
 * below, like a row of pointed daggers. Sharpness exaggerates the tip length.
 */
// scheme-mode: semantic — bg + dagger fill colors from fg pool
export const daggerPointStripes: PatternGenerator = {
  name: 'dagger-point-stripes',
  displayName: 'Dagger Point Stripes',
  description: 'Rows of sharp downward dagger points in cycling palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const pointCount = Math.max(2, Math.round(getParam(options, paramDefs, 'pointCount')));
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) / granularity;
    const ptW = width / pointCount;
    const tip = rowH * sharpness;

    const rows = Math.ceil(height / rowH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < rows; row++) {
      const top = row * rowH;
      ctx.fillStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      for (let p = -1; p <= pointCount; p++) {
        const x0 = p * ptW;
        ctx.beginPath();
        ctx.moveTo(x0, top);
        ctx.lineTo(x0 + ptW, top);
        ctx.lineTo(x0 + ptW / 2, top + tip);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
