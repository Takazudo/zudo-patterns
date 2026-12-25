import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'divisions', label: 'Divisions', min: 4, max: 20, step: 1, defaultValue: 8 },
  granularityParam(),
];

// scheme-mode: semantic
export const triangleHalfDropGrid: PatternGenerator = {
  name: 'triangle-half-drop-grid',
  displayName: 'Triangle Half-Drop Grid',
  description: 'Equilateral triangles in a half-drop layout, alternating two colors',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const triW = (Math.max(width, height) / divisions) * granularity;
    const triH = triW * (Math.sqrt(3) / 2);

    // Consume rand unconditionally for color picks
    const c0 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c1 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / triW) + 4;
    const rows = Math.ceil(height / triH) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, triW);

    ctx.save();
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const xBase = col * triW + ox + (row % 2 === 0 ? 0 : triW * 0.5);
        const yBase = row * triH + oy;

        // Up-pointing triangle
        ctx.beginPath();
        ctx.moveTo(xBase, yBase + triH);
        ctx.lineTo(xBase + triW * 0.5, yBase);
        ctx.lineTo(xBase + triW, yBase + triH);
        ctx.closePath();
        ctx.fillStyle = ((col + row) % 2 + 2) % 2 === 0 ? c0 : c1;
        ctx.fill();

        // Down-pointing triangle
        ctx.beginPath();
        ctx.moveTo(xBase, yBase + triH);
        ctx.lineTo(xBase + triW, yBase + triH);
        ctx.lineTo(xBase + triW * 0.5, yBase + triH * 2);
        ctx.closePath();
        ctx.fillStyle = ((col + row) % 2 + 2) % 2 === 1 ? c0 : c1;
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
