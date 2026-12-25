import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of checks across the canvas at granularity 1.
  { type: 'slider', key: 'checkCount', label: 'Check Count', min: 6, max: 28, step: 1, defaultValue: 14 },
  // Tint strength of the single gingham color over the bg.
  { type: 'slider', key: 'tint', label: 'Tint Strength', min: 0.25, max: 0.75, step: 0.05, defaultValue: 0.5 },
  // Granularity scales the check size (tiling).
  granularityParam({ label: 'Check Size' }),
];

/**
 * Gingham Twin Check — the classic two-thread gingham weave: a single color
 * laid in semi-transparent horizontal and vertical stripes so cells form three
 * tones — empty bg, single-overlap, and the dark double-overlap at crossings.
 */
// scheme-mode: minimal-2 — one fg tint layered over bg in two directions
export const ginghamTwinCheck: PatternGenerator = {
  name: 'gingham-twin-check',
  displayName: 'Gingham Twin Check',
  description: 'Single-color gingham weave with three tones from overlapping translucent stripes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const checkCount = Math.round(getParam(options, paramDefs, 'checkCount'));
    const tint = getParam(options, paramDefs, 'tint');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Seeded gingham color (consume rand() unconditionally).
    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / checkCount) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = withAlpha(color, tint);
    // Vertical translucent stripes on alternating columns.
    for (let col = -2; col < cols; col++) {
      if (((col % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(col * cell + ox, 0, cell, height);
    }
    // Horizontal translucent stripes on alternating rows — crossings darken.
    for (let row = -2; row < rows; row++) {
      if (((row % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(0, row * cell + oy, width, cell);
    }
  },
};
