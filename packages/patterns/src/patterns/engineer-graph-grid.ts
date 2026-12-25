import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of MAJOR graph squares across the shorter canvas axis.
  { type: 'slider', key: 'majors', label: 'Major Squares', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Fine subdivisions inside each major square (engineering graph paper).
  { type: 'slider', key: 'subdivisions', label: 'Subdivisions', min: 2, max: 8, step: 1, defaultValue: 5 },
  // Opacity of the faint fine grid relative to the bold major grid.
  { type: 'slider', key: 'fineFade', label: 'Fine Fade', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.3 },
  granularityParam({ label: 'Grid Scale' }),
];

/**
 * Engineer Graph Grid — engineering graph paper: bold major ruling squares with
 * a faint fine sub-grid nested inside each, so the eye reads two superimposed
 * scales. The classic measured-drawing backdrop.
 */
// scheme-mode: semantic — bg paper with major + fine rules drawn from the fg pool
export const engineerGraphGrid: PatternGenerator = {
  name: 'engineer-graph-grid',
  displayName: 'Engineer Graph Grid',
  description: 'Bold major graph squares with a faint fine sub-grid inside each',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const majors = getParam(options, paramDefs, 'majors');
    const subdivisions = getParam(options, paramDefs, 'subdivisions');
    const fineFade = getParam(options, paramDefs, 'fineFade');
    const granularity = getParam(options, paramDefs, 'granularity');

    const major = (Math.min(width, height) / majors) / granularity;
    const fine = major / subdivisions;

    const lineColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const majorWeight = Math.max(1.2, major * 0.02);
    const fineWeight = Math.max(0.5, fine * 0.04);

    // Fine grid first (faint), centered on the major-square lattice.
    const { ox: fox, oy: foy } = centeredGridOrigin(width, height, fine);
    ctx.fillStyle = withAlpha(lineColor, fineFade);
    const fineCols = Math.ceil(width / fine) + 4;
    const fineRows = Math.ceil(height / fine) + 4;
    for (let col = -2; col < fineCols; col++) {
      const x = col * fine + fox;
      if (x < -fine || x > width + fine) continue;
      ctx.fillRect(x - fineWeight / 2, 0, fineWeight, height);
    }
    for (let row = -2; row < fineRows; row++) {
      const y = row * fine + foy;
      if (y < -fine || y > height + fine) continue;
      ctx.fillRect(0, y - fineWeight / 2, width, fineWeight);
    }

    // Bold major grid on top.
    const { ox: mox, oy: moy } = centeredGridOrigin(width, height, major);
    ctx.fillStyle = lineColor;
    const majorCols = Math.ceil(width / major) + 4;
    const majorRows = Math.ceil(height / major) + 4;
    for (let col = -2; col < majorCols; col++) {
      const x = col * major + mox;
      if (x < -major || x > width + major) continue;
      ctx.fillRect(x - majorWeight / 2, 0, majorWeight, height);
    }
    for (let row = -2; row < majorRows; row++) {
      const y = row * major + moy;
      if (y < -major || y > height + major) continue;
      ctx.fillRect(0, y - majorWeight / 2, width, majorWeight);
    }
  },
};
