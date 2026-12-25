import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Shape of the concentric rings: squares or circles.
  { type: 'select', key: 'shape', label: 'Shape', options: [{ value: 0, label: 'Squares' }, { value: 1, label: 'Circles' }], defaultValue: 0 },
  // Tile grid count across the shorter dimension.
  { type: 'slider', key: 'tiles', label: 'Tile Count', min: 1, max: 8, step: 1, defaultValue: 3 },
];

/**
 * Concentric illusion — a grid of tiles, each filled with alternating
 * concentric squares (or circles). Adjacent tiles invert phase so the
 * pattern appears to pulse with depth.
 */
// scheme-mode: minimal-2
export const concentricIllusion: PatternGenerator = {
  name: 'concentric-illusion',
  displayName: 'Concentric Illusion',
  description: 'Nested rings of squares or circles in alternating light and dark fills, the contrast making the center seem to pulse and recede like a tunnel or optical-illusion target',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const useCircles = Math.round(getParam(options, paramDefs, 'shape')) === 1;
    const tiles = Math.round(getParam(options, paramDefs, 'tiles'));

    const cell = (Math.min(width, height) / tiles) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    // Number of concentric bands per tile.
    const bands = Math.max(3, Math.round(cell / 6));
    const step = (cell / 2) / bands;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        // Alternate phase per tile so neighbours pulse oppositely.
        const phase = (row + col) % 2;
        for (let b = bands; b >= 1; b--) {
          const r = b * step;
          ctx.fillStyle = (b + phase) % 2 === 0 ? colA : colB;
          if (useCircles) {
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
          }
        }
      }
    }
  },
};
