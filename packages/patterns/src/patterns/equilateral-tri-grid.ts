import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 20, step: 1, defaultValue: 10 },
  granularityParam(),
];

// scheme-mode: semantic
export const equilateralTriGrid: PatternGenerator = {
  name: 'equilateral-tri-grid',
  displayName: 'Equilateral Triangle Grid',
  description: 'A flat equilateral triangular tessellation tiling the plane, colored by triangle orientation and column parity',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const triH = (height / rowCount) * granularity;
    const triW = triH / (Math.sqrt(3) / 2); // equilateral: width = height / (sqrt(3)/2)
    const halfW = triW * 0.5;

    // Consume rand unconditionally for 3 color picks
    const c0 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c1 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c2 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const rows = Math.ceil(height / triH) + 4;
    const cols = Math.ceil(width / halfW) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, halfW);

    ctx.save();
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const xBase = col * halfW + ox;
        const yBase = row * triH + oy;
        // Alternate up/down triangles: even col = up-pointing, odd col = down-pointing
        const isUp = col % 2 === 0;
        const colorIdx = (((col % 3) + (row % 3) * 2) % 3 + 3) % 3;
        ctx.fillStyle = colorIdx === 0 ? c0 : colorIdx === 1 ? c1 : c2;

        ctx.beginPath();
        if (isUp) {
          ctx.moveTo(xBase + halfW, yBase);
          ctx.lineTo(xBase + triW, yBase + triH);
          ctx.lineTo(xBase, yBase + triH);
        } else {
          ctx.moveTo(xBase, yBase);
          ctx.lineTo(xBase + triW, yBase);
          ctx.lineTo(xBase + halfW, yBase + triH);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
