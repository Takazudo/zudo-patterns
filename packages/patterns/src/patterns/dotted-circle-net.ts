import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of circle cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 4, max: 14, step: 1, defaultValue: 8 },
  // Number of small dots placed around each circle's circumference.
  { type: 'slider', key: 'dotCount', label: 'Dots Per Circle', min: 6, max: 24, step: 1, defaultValue: 12 },
  // Radius of each individual dot in px.
  { type: 'slider', key: 'dotRadius', label: 'Dot Radius', min: 1, max: 4, step: 0.5, defaultValue: 2 },
  // Granularity scales the circle spacing (tiling).
  granularityParam({ label: 'Circle Size' }),
];

/**
 * Dotted Circle Net — a grid where each cell holds a ring built from evenly
 * spaced small dots, forming a perforated dotted-circle net.
 */
// scheme-mode: semantic — bg + fgColors cycle per cell
export const dottedCircleNet: PatternGenerator = {
  name: 'dotted-circle-net',
  displayName: 'Dotted Circle Net',
  description: 'A grid of rings each formed from evenly spaced small dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const dotCount = Math.round(getParam(options, paramDefs, 'dotCount'));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const radius = cell * 0.4;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillStyle = fgColors[wrapIndex(offset + col + row, fgColors.length)];
        for (let d = 0; d < dotCount; d++) {
          const a = (d / dotCount) * Math.PI * 2;
          const px = cx + Math.cos(a) * radius;
          const py = cy + Math.sin(a) * radius;
          ctx.beginPath();
          ctx.arc(px, py, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
