import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'apexCount',
    label: 'Apex Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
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
 * Chevron Band Stack — solid horizontal chevron bands stacked top to bottom.
 *
 * Each band is a single-color V-zigzag ribbon; adjacent bands cycle through the
 * shuffled foreground palette so the stack reads as bold layered chevrons.
 */
// scheme-mode: semantic — bg + chevron band colors from fg pool
export const chevronBandStack: PatternGenerator = {
  name: 'chevron-band-stack',
  displayName: 'Chevron Band Stack',
  description: 'Solid horizontal chevron bands stacked in cycling palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const apexCount = Math.max(1, Math.round(getParam(options, paramDefs, 'apexCount')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const bandH = (height / bandCount) / granularity;
    const segW = width / apexCount;
    const amp = bandH;

    const rows = Math.ceil(height / bandH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < rows; row++) {
      const y0 = row * bandH;
      ctx.fillStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(-segW, y0 + amp);
      for (let a = -1; a <= apexCount; a++) {
        ctx.lineTo((a + 0.5) * segW, y0);
        ctx.lineTo((a + 1) * segW, y0 + amp);
      }
      for (let a = apexCount; a >= -1; a--) {
        ctx.lineTo((a + 1) * segW, y0 + bandH + amp);
        ctx.lineTo((a + 0.5) * segW, y0 + bandH);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
