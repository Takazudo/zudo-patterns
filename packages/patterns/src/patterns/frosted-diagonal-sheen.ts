import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of soft diagonal light streaks sweeping across the field.
  { type: 'slider', key: 'streaks', label: 'Streaks', min: 2, max: 12, step: 1, defaultValue: 5 },
  // Peak opacity of each frosted sheen band.
  { type: 'slider', key: 'sheen', label: 'Sheen', min: 0.05, max: 0.4, step: 0.05, defaultValue: 0.18 },
  // Tilt angle of the diagonal streaks in degrees.
  { type: 'slider', key: 'angle', label: 'Angle', min: 15, max: 75, step: 5, defaultValue: 45, advanced: true },
  // Granularity multiplies the streak count for a finer frosted texture.
  granularityParam({ label: 'Streak Density' }),
];

/**
 * Frosted Diagonal Sheen — broad soft bands of light raking across the field at a
 * diagonal, each a translucent sheen that brightens then fades, like light
 * glancing off frosted glass. A clean backdrop with a subtle satin gleam.
 */
// scheme-mode: semantic — bg base with diagonal sheen bands from the fg pool
export const frostedDiagonalSheen: PatternGenerator = {
  name: 'frosted-diagonal-sheen',
  displayName: 'Frosted Diagonal Sheen',
  description: 'Broad soft bands of light raking diagonally across the field like a satin gleam on frosted glass',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const streaksBase = getParam(options, paramDefs, 'streaks');
    const sheen = getParam(options, paramDefs, 'sheen');
    const angle = getParam(options, paramDefs, 'angle');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the streak count — higher = denser sheen.
    const streaks = Math.max(2, Math.round(streaksBase * granularity));

    const rad = (angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const diag = Math.sqrt(width * width + height * height);
    const cx = width / 2;
    const cy = height / 2;

    // Project the gradient along the perpendicular of the streak direction so
    // bands stack across the field; seed the color (consume rand() always).
    const colorStart = Math.floor(rand() * fgColors.length);
    const px = -sin;
    const py = cos;
    const grad = ctx.createLinearGradient(
      cx - px * diag / 2, cy - py * diag / 2,
      cx + px * diag / 2, cy + py * diag / 2,
    );

    // Collect all stops first, then add in ascending position order
    // (addColorStop throws on out-of-order positions; streaks may overlap).
    const stops: Array<{ pos: number; color: string }> = [];
    for (let i = 0; i < streaks; i++) {
      // Each streak: a bright peak surrounded by transparent shoulders.
      const center = (i + 0.5 + (rand() - 0.5) * 0.3) / streaks;
      const halfW = 0.35 / streaks;
      const color = fgColors[(colorStart + i) % fgColors.length];
      const lo = Math.max(0, Math.min(1, center - halfW));
      const mid = Math.max(0, Math.min(1, center));
      const hi = Math.max(0, Math.min(1, center + halfW));
      stops.push({ pos: lo, color: withAlpha(color, 0) });
      stops.push({ pos: mid, color: withAlpha(color, sheen) });
      stops.push({ pos: hi, color: withAlpha(color, 0) });
    }
    stops.sort((a, b) => a.pos - b.pos);
    for (const s of stops) grad.addColorStop(s.pos, s.color);

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  },
};
