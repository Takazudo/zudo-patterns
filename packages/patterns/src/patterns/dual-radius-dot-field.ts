import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of cells across the width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 6, max: 20, step: 1, defaultValue: 11 },
  // Radius of the big dots (fraction of half-cell).
  { type: 'slider', key: 'bigScale', label: 'Big Dot', min: 0.4, max: 0.85, step: 0.05, defaultValue: 0.62 },
  // Radius of the small interstitial dots (fraction of half-cell).
  { type: 'slider', key: 'smallScale', label: 'Small Dot', min: 0.1, max: 0.4, step: 0.02, defaultValue: 0.22 },
  // Granularity divides cell size: higher = smaller, denser two-size field.
  granularityParam({ label: 'Dot Density' }),
];

/**
 * Dual Radius Dot Field — a two-size polka layout: large dots on the primary
 * lattice with smaller dots tucked into the gaps between them, alternating
 * colors. The classic big-and-small two-size dot pattern.
 */
// scheme-mode: semantic — bg base with alternating large and small fg dots
export const dualRadiusDotField: PatternGenerator = {
  name: 'dual-radius-dot-field',
  displayName: 'Dual Radius Dot Field',
  description: 'Two-size dot layout: large dots on the lattice, small dots tucked in the gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const bigScale = getParam(options, paramDefs, 'bigScale');
    const smallScale = getParam(options, paramDefs, 'smallScale');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(2, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const bigR = (cell / 2) * bigScale;
    const smallR = (cell / 2) * smallScale;

    const bigColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const smallColor = fgColors[(Math.floor(rand() * fgColors.length) + 2) % fgColors.length];

    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;

    // Pass 1: big dots on the cell centers.
    ctx.fillStyle = bigColor;
    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, bigR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Pass 2: small dots on the cell corners (the gaps between big dots).
    ctx.fillStyle = smallColor;
    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, smallR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
