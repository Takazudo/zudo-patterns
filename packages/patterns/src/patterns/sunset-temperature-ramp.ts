import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, rgbToHex } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Direction of the temperature ramp in degrees (0 = warm-left → cool-right).
  { type: 'slider', key: 'angle', label: 'Angle', min: 0, max: 360, step: 15, defaultValue: 90 },
  // Overall warmth bias added across the whole field (positive = warmer).
  { type: 'slider', key: 'warmth', label: 'Warmth Bias', min: -0.3, max: 0.3, step: 0.05, defaultValue: 0.1, advanced: true },
  // Granularity sets the number of discrete temperature steps in the ramp.
  granularityParam({ label: 'Ramp Steps' }),
];

/**
 * Sunset Temperature Ramp — a smooth wash that shifts from a warm palette tone to
 * a cool one across the field, nudging each end's color temperature like the sky
 * grading from a warm horizon to a cool zenith at sunset.
 */
// scheme-mode: minimal-2 — two fg tones graded across the field by temperature
export const sunsetTemperatureRamp: PatternGenerator = {
  name: 'sunset-temperature-ramp',
  displayName: 'Sunset Temperature Ramp',
  description: 'Smooth wash grading from a warm tone to a cool one across the field like a sunset sky',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const angle = getParam(options, paramDefs, 'angle');
    const warmth = getParam(options, paramDefs, 'warmth');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Two seeded endpoint colors (consume rand() unconditionally).
    const a = Math.floor(rand() * fgColors.length);
    const b = Math.floor(rand() * fgColors.length);
    const [warmR, warmG, warmB] = hexToRgb(fgColors[a % fgColors.length]);
    const [coolR, coolG, coolB] = hexToRgb(fgColors[(b + 2) % fgColors.length]);

    const rad = (angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const halfDiag = Math.sqrt(width * width + height * height) / 2;
    const cx = width / 2;
    const cy = height / 2;
    const grad = ctx.createLinearGradient(
      cx - cos * halfDiag, cy - sin * halfDiag,
      cx + cos * halfDiag, cy + sin * halfDiag,
    );

    // Granularity sets how many discrete steps the temperature ramp is sampled at.
    const steps = Math.max(2, Math.round(6 * granularity));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      // Interpolate warm → cool, then nudge channel temperature by warmth bias.
      const r = warmR * (1 - t) + coolR * t + warmth * 40 * (1 - t);
      const g = warmG * (1 - t) + coolG * t;
      const bch = coolB * t + warmB * (1 - t) - warmth * 40 * (1 - t);
      grad.addColorStop(t, rgbToHex(r, g, bch));
    }

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  },
};
