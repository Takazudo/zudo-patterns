import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandCount', label: 'Band Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'trisPerBand', label: 'Triangles Per Band', min: 4, max: 16, step: 1, defaultValue: 8 },
  granularityParam(),
];

// scheme-mode: semantic
export const triangleFanBands: PatternGenerator = {
  name: 'triangle-fan-bands',
  displayName: 'Triangle Fan Bands',
  description: 'Rows of triangles in fan-like bands alternating left/right creating a chevron-fan visual',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const trisPerBand = Math.round(getParam(options, paramDefs, 'trisPerBand'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const bandH = (height / bandCount) * granularity;
    const triW = width / trisPerBand;

    // Consume rand unconditionally for 3 color picks
    const c0 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c1 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c2 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const rows = Math.ceil(height / bandH) + 4;
    const cols = Math.ceil(width / triW) + 4;

    ctx.save();
    for (let row = -2; row < rows; row++) {
      const yBase = row * bandH;
      const bandParity = row % 2;
      for (let col = -2; col < cols; col++) {
        const xBase = col * triW;
        const colorIdx = ((col % 3) + 3) % 3;
        ctx.fillStyle = colorIdx === 0 ? c0 : colorIdx === 1 ? c1 : c2;

        ctx.beginPath();
        if (bandParity === 0) {
          // Fan left: triangles point left
          ctx.moveTo(xBase + triW, yBase);
          ctx.lineTo(xBase, yBase + bandH * 0.5);
          ctx.lineTo(xBase + triW, yBase + bandH);
        } else {
          // Fan right: triangles point right
          ctx.moveTo(xBase, yBase);
          ctx.lineTo(xBase + triW, yBase + bandH * 0.5);
          ctx.lineTo(xBase, yBase + bandH);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
