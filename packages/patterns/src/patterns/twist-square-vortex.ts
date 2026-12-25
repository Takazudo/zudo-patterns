import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Base cell size in px (before granularity fold).
  { type: 'slider', key: 'cell', label: 'Cell Size', min: 10, max: 48, step: 1, defaultValue: 22 },
  // Twist strength — radians of rotation per unit normalized radius from center.
  { type: 'slider', key: 'twist', label: 'Twist Strength', min: 0, max: 4, step: 0.1, defaultValue: 2 },
  // Square fill ratio within each cell.
  { type: 'slider', key: 'fillRatio', label: 'Fill Ratio', min: 0.3, max: 0.95, step: 0.05, defaultValue: 0.8 },
];

/**
 * Twist square vortex — a checkerboard of small squares each rotated by an
 * amount proportional to its distance from the center, so the rigid grid
 * appears to swirl into a vortex even though the cells stay on a lattice.
 */
// scheme-mode: minimal-2
export const twistSquareVortex: PatternGenerator = {
  name: 'twist-square-vortex',
  displayName: 'Twist Square Vortex',
  description: 'Lattice of squares rotated by distance from center to swirl into a vortex',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cell') / granularity;
    const twist = getParam(options, paramDefs, 'twist');
    const fillRatio = getParam(options, paramDefs, 'fillRatio');

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / cell) + 6;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const sq = cell * fillRatio;

    for (let row = -3; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        const gx = col * cell + ox + cell / 2;
        const gy = row * cell + oy + cell / 2;
        if (gx < -cell || gx > width + cell || gy < -cell || gy > height + cell) continue;
        const d = Math.hypot(gx - cx, gy - cy);
        const angle = (d / maxR) * twist;
        ctx.save();
        ctx.translate(gx, gy);
        ctx.rotate(angle);
        ctx.fillStyle = ((col + row) & 1) === 0 ? colA : colB;
        ctx.fillRect(-sq / 2, -sq / 2, sq, sq);
        ctx.restore();
      }
    }
  },
};
