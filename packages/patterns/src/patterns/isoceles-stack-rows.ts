import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'apexRatio', label: 'Apex Ratio', min: 0.5, max: 2.5, step: 0.1, defaultValue: 1.2 },
  granularityParam(),
];

// scheme-mode: semantic
export const isocelesStackRows: PatternGenerator = {
  name: 'isoceles-stack-rows',
  displayName: 'Isosceles Stack Rows',
  description: 'Isosceles triangles stacked in rows alternating up and down with variable apex height',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const apexRatio = getParam(options, paramDefs, 'apexRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) * granularity;
    const triW = rowH / apexRatio;
    const triH = rowH;

    // Consume rand unconditionally for color picks
    const c0 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c1 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c2 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / triW) + 4;

    ctx.save();
    for (let row = -2; row < rows; row++) {
      const yBase = row * triH;
      const isUp = row % 2 === 0;
      for (let col = -2; col < cols; col++) {
        const xBase = col * triW;
        const colorPick = ((col + row) % 3 + 3) % 3;
        ctx.fillStyle = colorPick === 0 ? c0 : colorPick === 1 ? c1 : c2;
        ctx.beginPath();
        if (isUp) {
          // Up-pointing
          ctx.moveTo(xBase + triW * 0.5, yBase);
          ctx.lineTo(xBase + triW, yBase + triH);
          ctx.lineTo(xBase, yBase + triH);
        } else {
          // Down-pointing
          ctx.moveTo(xBase, yBase);
          ctx.lineTo(xBase + triW, yBase);
          ctx.lineTo(xBase + triW * 0.5, yBase + triH);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
