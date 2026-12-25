import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of zigzag rows down the canvas at granularity 1.
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 22, step: 1, defaultValue: 10 },
  // Dots per zigzag tooth segment.
  { type: 'slider', key: 'dotsPerTooth', label: 'Dots / Tooth', min: 2, max: 8, step: 1, defaultValue: 4 },
  // Dot radius as a fraction of row height.
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.04, max: 0.18, step: 0.01, defaultValue: 0.09 },
  // Granularity scales the zigzag row (tiling).
  granularityParam({ label: 'Row Size' }),
];

/**
 * Zigzag Dot Trail — rows of dots laid out along an invisible zigzag path, so the
 * pattern reads as dotted chevron trails marching across the canvas.
 */
// scheme-mode: semantic — bg + per-row fg dot trails
export const zigzagDotTrail: PatternGenerator = {
  name: 'zigzag-dot-trail',
  displayName: 'Zigzag Dot Trail',
  description: 'Rows of dots traced along a zigzag chevron path',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const dotsPerTooth = Math.round(getParam(options, paramDefs, 'dotsPerTooth'));
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const rowH = (Math.max(width, height) / rowCount) * granularity;
    const toothW = rowH;
    const { ox, oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / toothW) + 4;

    const radius = Math.max(0.5, rowH * dotSize);
    const yHi = rowH * 0.15;
    const yLo = rowH * 0.6;

    for (let row = -2; row < rows; row++) {
      const yBase = row * rowH + oy;
      ctx.fillStyle = fgColors[(pick + row + 1000) % fgColors.length];
      for (let col = -2; col < cols; col++) {
        const x0 = col * toothW + ox;
        for (let s = 0; s < dotsPerTooth * 2; s++) {
          const t = s / (dotsPerTooth * 2);
          const x = x0 + t * toothW;
          // V path: down for first half, up for second half
          const localT = t < 0.5 ? t * 2 : (1 - t) * 2;
          const y = yBase + yHi + localT * (yLo - yHi);
          if (x < -toothW || x > width + toothW) continue;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
