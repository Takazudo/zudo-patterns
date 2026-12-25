import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'shearAngle', label: 'Shear Angle', min: 15, max: 60, step: 1, defaultValue: 30 },
  granularityParam(),
];

// scheme-mode: semantic
export const rhombusTessellationField: PatternGenerator = {
  name: 'rhombus-tessellation-field',
  displayName: 'Rhombus Tessellation Field',
  description: 'Parallelogram/rhombus tiles tessellating the plane at an angle, colored by row+column parity',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const shearAngle = getParam(options, paramDefs, 'shearAngle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cellH = (height / rowCount) * granularity;
    const cellW = cellH; // square cells that get sheared
    const shear = Math.tan((shearAngle * Math.PI) / 180) * cellH;

    // Consume rand unconditionally for 3 color picks
    const c0 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c1 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const c2 = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const rows = Math.ceil(height / cellH) + 4;
    const cols = Math.ceil((width + Math.abs(shear) * rows) / cellW) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cellW);

    ctx.save();
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Shear x by row * shear amount
        const x = col * cellW + ox + row * shear * 0.5;
        const y = row * cellH + oy;

        const colorIdx = ((col + row) % 3 + 3) % 3;
        ctx.fillStyle = colorIdx === 0 ? c0 : colorIdx === 1 ? c1 : c2;

        // Draw rhombus (parallelogram)
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + cellW, y);
        ctx.lineTo(x + cellW + shear * 0.5, y + cellH);
        ctx.lineTo(x + shear * 0.5, y + cellH);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
