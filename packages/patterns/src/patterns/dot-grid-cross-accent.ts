import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of dot columns across the width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 8, max: 26, step: 1, defaultValue: 14 },
  // Radius of the regular field dots as a fraction of half-cell.
  { type: 'slider', key: 'dotScale', label: 'Dot Scale', min: 0.15, max: 0.4, step: 0.02, defaultValue: 0.26 },
  // Every Nth cell gets a cross accent instead of a dot.
  { type: 'slider', key: 'accentEvery', label: 'Accent Spacing', min: 2, max: 6, step: 1, defaultValue: 3 },
  // Granularity divides cell size: higher = denser dot grid.
  granularityParam({ label: 'Grid Density' }),
];

/**
 * Dot Grid Cross Accent — an even field of small dots punctuated at regular
 * intervals by little plus-sign crosses in a contrasting palette color. The
 * technical dot-grid with accent marks: notebook-precise, rhythmic.
 */
// scheme-mode: semantic — bg base, fg dots, fg accent crosses
export const dotGridCrossAccent: PatternGenerator = {
  name: 'dot-grid-cross-accent',
  displayName: 'Dot Grid Cross Accent',
  description: 'Even dot grid punctuated by plus-sign cross accents at regular intervals',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const dotScale = getParam(options, paramDefs, 'dotScale');
    const accentEvery = getParam(options, paramDefs, 'accentEvery');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(2, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const dotR = (cell / 2) * dotScale;
    const armLen = cell * 0.22;
    const armW = Math.max(1, cell * 0.06);

    const dotColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const crossColor = fgColors[(Math.floor(rand() * fgColors.length) + 3) % fgColors.length];

    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        const isAccent =
          ((col % accentEvery) + accentEvery) % accentEvery === 0 &&
          ((row % accentEvery) + accentEvery) % accentEvery === 0;
        if (isAccent) {
          ctx.fillStyle = crossColor;
          ctx.fillRect(cx - armLen, cy - armW / 2, armLen * 2, armW);
          ctx.fillRect(cx - armW / 2, cy - armLen, armW, armLen * 2);
        } else {
          ctx.fillStyle = dotColor;
          ctx.beginPath();
          ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
