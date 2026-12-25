import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of brick columns across the canvas at granularity 1.
  { type: 'slider', key: 'brickCount', label: 'Brick Count', min: 4, max: 16, step: 1, defaultValue: 9 },
  // Horizontal offset of alternating rows as a fraction of brick width.
  { type: 'slider', key: 'offset', label: 'Row Offset', min: 0.2, max: 0.5, step: 0.05, defaultValue: 0.5 },
  // Granularity scales the brick size (tiling).
  granularityParam({ label: 'Brick Size' }),
];

/**
 * Brick Offset Checks — a running-bond brick layout where alternating rows are
 * shifted horizontally and each brick takes an alternating check color, marrying
 * masonry stagger with a two-tone check.
 */
// scheme-mode: minimal-2 — alternating fg check colors over bg, brick-offset rows
export const brickOffsetChecks: PatternGenerator = {
  name: 'brick-offset-checks',
  displayName: 'Brick Offset Checks',
  description: 'Running-bond brick layout with alternating check colors and staggered rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const brickCount = Math.round(getParam(options, paramDefs, 'brickCount'));
    const offset = getParam(options, paramDefs, 'offset');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Two seeded brick colors (consume rand() unconditionally).
    const rot = Math.floor(rand() * fgColors.length);
    const colA = fgColors[rot % fgColors.length];
    const colB = fgColors[(rot + 1) % fgColors.length];

    const bw = (Math.max(width, height) / brickCount) * granularity;
    const bh = bw / 2;
    const { ox, oy } = centeredGridOrigin(width, height, bw);

    const cols = Math.ceil(width / bw) + 5;
    const rows = Math.ceil(height / bh) + 4;
    const gap = Math.max(1, bw * 0.04);

    for (let row = -2; row < rows; row++) {
      const shift = (((row % 2) + 2) % 2 === 0) ? 0 : bw * offset;
      const y = row * bh + oy;
      if (y < -bh || y > height + bh) continue;
      for (let col = -3; col < cols; col++) {
        const x = col * bw + ox - shift;
        if (x < -bw || x > width + bw) continue;
        ctx.fillStyle = ((row + col) % 2 === 0) ? colA : colB;
        ctx.fillRect(x + gap, y + gap, bw - 2 * gap, bh - 2 * gap);
      }
    }
  },
};
