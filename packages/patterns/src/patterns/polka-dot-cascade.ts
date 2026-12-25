import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of dot columns across the width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 5, max: 18, step: 1, defaultValue: 9 },
  // Dot radius as a fraction of the half-cell.
  { type: 'slider', key: 'dotScale', label: 'Dot Scale', min: 0.3, max: 0.85, step: 0.05, defaultValue: 0.55 },
  // How much each successive row grows the dots (cascade ramp).
  { type: 'slider', key: 'cascade', label: 'Cascade', min: 0, max: 0.6, step: 0.05, defaultValue: 0.3 },
  // Granularity divides cell size: higher = smaller, denser polka dots.
  granularityParam({ label: 'Dot Density' }),
];

/**
 * Polka Dot Cascade — the classic offset polka-dot grid, but the dots swell
 * gradually from top to bottom so the field reads as a cascade of growing
 * spots. Cheerful, rhythmic, brush-and-fabric polka dots.
 */
// scheme-mode: semantic — bg base with fg-colored offset polka dots
export const polkaDotCascade: PatternGenerator = {
  name: 'polka-dot-cascade',
  displayName: 'Polka Dot Cascade',
  description: 'Offset polka-dot grid whose dots swell from top to bottom in a cascade',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const dotScale = getParam(options, paramDefs, 'dotScale');
    const cascade = getParam(options, paramDefs, 'cascade');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(2, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const baseR = (cell / 2) * dotScale;

    const start = Math.floor(rand() * fgColors.length);

    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < nRows; row++) {
      const xShift = row % 2 === 0 ? 0 : cell / 2;
      // Vertical cascade ramp based on fractional canvas height.
      const t = (row * cell + oy) / height;
      const r = baseR * (1 + cascade * Math.max(0, Math.min(1, t)));
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox + cell / 2 + xShift;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillStyle = fgColors[wrapIndex(start + col, fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
