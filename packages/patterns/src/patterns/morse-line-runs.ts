import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Vertical spacing (px, pre-granularity) between successive morse lines.
  { type: 'slider', key: 'rowSpacing', label: 'Line Spacing', min: 12, max: 56, step: 1, defaultValue: 26 },
  // Base unit length (px, pre-granularity) — a dot is one unit, a dash three.
  { type: 'slider', key: 'unit', label: 'Code Unit', min: 4, max: 20, step: 1, defaultValue: 9 },
  // Probability that a given symbol is a dash rather than a dot.
  { type: 'slider', key: 'dashChance', label: 'Dash Chance', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.4 },
  granularityParam({ label: 'Code Scale' }),
];

/**
 * Morse Line Runs — horizontal rows of dots and dashes spaced like Morse code,
 * each row a different pseudo-random sequence. Granularity divides the spacing and
 * unit length so higher values give larger, sparser code.
 */
// scheme-mode: semantic — bg base with dot/dash code marks from the fg pool
export const morseLineRuns: PatternGenerator = {
  name: 'morse-line-runs',
  displayName: 'Morse Line Runs',
  description: 'Horizontal rows of dots and dashes spaced like Morse code',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowSpacing = getParam(options, paramDefs, 'rowSpacing');
    const unit = getParam(options, paramDefs, 'unit');
    const dashChance = getParam(options, paramDefs, 'dashChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = rowSpacing / granularity;
    const u = unit / granularity;
    const markH = Math.max(1, rowH * 0.4);
    const { oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;

    for (let r = -2; r < rows; r++) {
      const y = r * rowH + oy;
      if (y < -rowH || y > height + rowH) {
        // Stable rand() consumption per row (one color pick).
        rand();
        continue;
      }
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      ctx.fillStyle = color;
      // Lay symbols left-to-right; advance by symbol length plus a one-unit gap.
      let x = -u * 3;
      while (x < width + u) {
        const dash = rand() < dashChance;
        const len = dash ? u * 3 : u;
        if (x + len > 0 && x < width) {
          ctx.fillRect(x, y, len, markH);
        }
        x += len + u;
      }
    }
  },
};
