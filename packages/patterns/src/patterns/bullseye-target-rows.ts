import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of bullseye targets across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Target Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Filled concentric bands per bullseye.
  { type: 'slider', key: 'bandCount', label: 'Band Count', min: 3, max: 8, step: 1, defaultValue: 5 },
  // Granularity scales the target size (tiling).
  granularityParam({ label: 'Target Size' }),
];

/**
 * Bullseye Target Rows — rows of filled bullseye targets, each a stack of
 * alternating concentric discs from outer band to center dot.
 */
// scheme-mode: semantic — bg + fgColors alternate per band
export const bullseyeTargetRows: PatternGenerator = {
  name: 'bullseye-target-rows',
  displayName: 'Bullseye Target Rows',
  description: 'Rows of filled bullseye targets with alternating concentric bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const maxR = cell * 0.46;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        // Paint outer-to-inner so smaller discs overpaint larger ones.
        for (let b = bandCount; b >= 1; b--) {
          const radius = (maxR * b) / bandCount;
          const colorIdx = b % 2 === 0 ? offset : offset + 1;
          ctx.fillStyle = fgColors[((colorIdx % fgColors.length) + fgColors.length) % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
