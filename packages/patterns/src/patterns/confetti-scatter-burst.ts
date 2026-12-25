import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of confetti pieces at granularity 1 (count-based).
  { type: 'slider', key: 'pieces', label: 'Confetti', min: 80, max: 600, step: 20, defaultValue: 260 },
  // Max length of an individual confetti sprinkle in pixels.
  { type: 'slider', key: 'maxLen', label: 'Piece Size', min: 4, max: 18, step: 1, defaultValue: 10 },
  // Fraction of pieces drawn as round dots vs. elongated sprinkles.
  { type: 'slider', key: 'dotMix', label: 'Dot Mix', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  // Granularity multiplies the confetti count by g^2 (count-based).
  granularityParam({ label: 'Confetti Density' }),
];

/**
 * Confetti Scatter Burst — a festive scatter of randomly rotated sprinkles and
 * round dots in every palette color, tossed across the canvas. Party confetti /
 * birthday-card sprinkles: playful, colorful, irregular.
 */
// scheme-mode: indexed — every fg color used directly per piece
export const confettiScatterBurst: PatternGenerator = {
  name: 'confetti-scatter-burst',
  displayName: 'Confetti Scatter Burst',
  description: 'Festive scatter of rotated sprinkles and round dots in every palette color',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const pieces = getParam(options, paramDefs, 'pieces');
    const maxLen = getParam(options, paramDefs, 'maxLen');
    const dotMix = getParam(options, paramDefs, 'dotMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Count-based: multiply by granularity^2, bound by width*height.
    const count = Math.min(width * height, Math.floor(pieces * granularity * granularity));

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const angle = rand() * Math.PI * 2;
      const len = 4 + rand() * (maxLen - 4);
      const colorPick = rand();
      const shapePick = rand();
      ctx.fillStyle = fgColors[Math.floor(colorPick * fgColors.length) % fgColors.length];
      if (shapePick < dotMix) {
        // Round sprinkle.
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, len * 0.3), 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Elongated confetti stick, rotated.
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        const w = Math.max(1.5, len * 0.35);
        ctx.fillRect(-len / 2, -w / 2, len, w);
        ctx.restore();
      }
    }
  },
};
