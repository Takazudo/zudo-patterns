import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Diagonal band period in px (pre-granularity) measured perpendicular to the slant.
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 8, max: 48, step: 1, defaultValue: 20 },
  // Slant angle of the candy bands, in degrees from vertical.
  { type: 'slider', key: 'angle', label: 'Slant Angle', min: 15, max: 75, step: 1, defaultValue: 45 },
  // Width of the painted candy band as a fraction of its full period.
  { type: 'slider', key: 'duty', label: 'Band Fill', min: 0.3, max: 0.8, step: 0.05, defaultValue: 0.5 },
  granularityParam({ label: 'Band Scale' }),
];

/**
 * Candy Cane Stripes — bold diagonal bands alternating between two colors with a
 * blank channel between them, evoking a candy-cane wrap. Granularity divides the
 * band period so higher values give wider, fewer bands.
 */
// scheme-mode: minimal-2 — bg base with two alternating diagonal candy bands
export const candyCaneStripes: PatternGenerator = {
  name: 'candy-cane-stripes',
  displayName: 'Candy Cane Stripes',
  description: 'Bold alternating diagonal bands with a blank channel between',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const angle = getParam(options, paramDefs, 'angle');
    const duty = getParam(options, paramDefs, 'duty');
    const granularity = getParam(options, paramDefs, 'granularity');

    const period = bandWidth / granularity;
    const rad = (angle * Math.PI) / 180;
    // Projection axis perpendicular to the band direction.
    const nx = Math.cos(rad);
    const ny = Math.sin(rad);

    const colorA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const colorB = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    // Project all 4 corners onto the band axis to bound the index range.
    const corners = [
      [0, 0], [width, 0], [0, height], [width, height],
    ].map(([x, y]) => x * nx + y * ny);
    const minP = Math.min(...corners);
    const maxP = Math.max(...corners);

    // Draw each painted band as a thick rotated rectangle via two-corner polygon.
    const px = -ny; // band direction
    const py = nx;
    const span = Math.hypot(width, height) * 2;
    const startIdx = Math.floor(minP / period) - 2;
    const endIdx = Math.ceil(maxP / period) + 2;

    for (let i = startIdx; i <= endIdx; i++) {
      const p0 = i * period;
      const p1 = p0 + period * duty;
      ctx.fillStyle = i % 2 === 0 ? colorA : colorB;
      ctx.beginPath();
      ctx.moveTo(nx * p0 - px * span, ny * p0 - py * span);
      ctx.lineTo(nx * p0 + px * span, ny * p0 + py * span);
      ctx.lineTo(nx * p1 + px * span, ny * p1 + py * span);
      ctx.lineTo(nx * p1 - px * span, ny * p1 - py * span);
      ctx.closePath();
      ctx.fill();
    }
  },
};
