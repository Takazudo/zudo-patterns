import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of stacked ripple contour lines down the canvas at granularity 1.
  { type: 'slider', key: 'lineCount', label: 'Line Count', min: 8, max: 40, step: 1, defaultValue: 20 },
  // Vertical sway amplitude as a fraction of line spacing.
  { type: 'slider', key: 'sway', label: 'Sway', min: 0.1, max: 1.2, step: 0.05, defaultValue: 0.6 },
  // Stroke width of each swell contour in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  // Granularity scales the line spacing (tiling).
  granularityParam({ label: 'Spacing' }),
];

/**
 * Ocean Swell Ripples — many thin horizontal contour lines, each warped by a
 * blend of two sine frequencies so the field reads as a calm rippling sea.
 */
// scheme-mode: minimal-2 — bg + one fg ripple color
export const oceanSwellRipples: PatternGenerator = {
  name: 'ocean-swell-ripples',
  displayName: 'Ocean Swell Ripples',
  description: 'Thin horizontal contour lines warped by blended sine swells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const sway = getParam(options, paramDefs, 'sway');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    ctx.strokeStyle = fgColors[pick % fgColors.length];
    ctx.lineWidth = lineWidth;

    const spacing = (height / lineCount) * granularity;
    const amp = spacing * sway;
    const rows = Math.ceil(height / spacing) + 4;
    const w1 = (2 * Math.PI * 2) / Math.max(1, width);
    const w2 = (2 * Math.PI * 3.5) / Math.max(1, width);
    const step = Math.max(2, Math.floor(width / 160));

    for (let row = -2; row < rows; row++) {
      const baseY = row * spacing;
      const phase = row * 0.7;
      ctx.beginPath();
      for (let x = -step; x <= width + step; x += step) {
        const y = baseY + (Math.sin(x * w1 + phase) + 0.5 * Math.sin(x * w2 - phase)) * amp;
        if (x === -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
