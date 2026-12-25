import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of Greek-cross cells across the canvas at granularity 1.
  { type: 'slider', key: 'crossCount', label: 'Cross Count', min: 4, max: 14, step: 1, defaultValue: 7 },
  // Arm length as a fraction of the cell (equal-arm Greek cross).
  { type: 'slider', key: 'armLength', label: 'Arm Length', min: 0.3, max: 0.48, step: 0.01, defaultValue: 0.42 },
  // Granularity scales the cross cell size (tiling).
  granularityParam({ label: 'Cross Size' }),
];

/**
 * Greek Cross Lattice — a dense lattice of equal-armed Greek crosses with thin
 * gaps, reading as an interlocking cross network.
 */
// scheme-mode: minimal-2 — one fg cross color over open bg
export const greekCrossLattice: PatternGenerator = {
  name: 'greek-cross-lattice',
  displayName: 'Greek Cross Lattice',
  description: 'A dense lattice of equal-armed Greek crosses',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const crossCount = Math.round(getParam(options, paramDefs, 'crossCount'));
    const armLength = getParam(options, paramDefs, 'armLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / crossCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const span = cell * armLength;
    const thick = span * 0.5;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.fillStyle = color;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillRect(cx - thick * 0.5, cy - span, thick, span * 2);
        ctx.fillRect(cx - span, cy - thick * 0.5, span * 2, thick);
      }
    }
  },
};
