import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 2, max: 12, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'depthRings', label: 'Pit Depth Rings', min: 3, max: 12, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'shrink', label: 'Step Inset', min: 0.55, max: 0.9, step: 0.02, defaultValue: 0.78 },
  { type: 'slider', key: 'wallShade', label: 'Wall Shading', min: 0.05, max: 0.3, step: 0.02, defaultValue: 0.14 },
  colorOffsetParam(),
];

/**
 * Stepwell pit — a grid of inverted stepped pyramids (Indian stepwell / chand
 * baori). Each cell is a square pit descending in concentric square steps; each
 * ring is inset and shaded progressively darker toward the bottom, so the eye
 * reads a recessed well. Rings draw outer→inner (top of the pit first, deepest
 * last) — correct painter order for a concave recess. Offscreen cells skipped.
 */
// scheme-mode: semantic — bg + per-cell pit color with descending wall shade
export const stepwellPit: PatternGenerator = {
  name: 'stepwell-pit',
  displayName: 'Stepwell Pit',
  description: 'Grid of inverted stepped square pits (recessed wells)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const depthRings = getParam(options, paramDefs, 'depthRings');
    const shrink = getParam(options, paramDefs, 'shrink');
    const wallShade = getParam(options, paramDefs, 'wallShade');

    const cell = Math.max(width, height) / gridDivisions;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const colors: string[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const line: string[] = [];
      for (let col = 0; col < cols + 4; col++) {
        line.push(rotatedFg[Math.floor(rand() * rotatedFg.length)]);
      }
      colors.push(line);
    }

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        const color = colors[(row + 2) % colors.length][(col + 2) % colors[0].length];
        const cx = x0 + cell / 2;
        const cy = y0 + cell / 2;

        // Outer ring first (rim), then increasingly inset+darker steps down.
        for (let k = 0; k < depthRings; k++) {
          const halfSize = (cell / 2) * Math.pow(shrink, k);
          // Slight downward-shift each step to bias light to the upper inner wall.
          const shift = halfSize * 0.06;
          const dark = wallShade * k;
          ctx.fillStyle = k === 0 ? lighten(color, wallShade) : darken(color, dark);
          ctx.fillRect(cx - halfSize, cy - halfSize + shift, halfSize * 2, halfSize * 2);
        }
      }
    }
  },
};
