import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'dotSpacing', label: 'Dot Spacing', type: 'slider', min: 4, max: 22, step: 1, defaultValue: 10 },
  { key: 'gradientDir', label: 'Gradient', type: 'select', options: [{ value: 0, label: 'Top → bottom' }, { value: 1, label: 'Bottom → top' }, { value: 2, label: 'Left → right' }, { value: 3, label: 'Right → left' }], defaultValue: 0 },
  { key: 'dotGain', label: 'Dot Gain', type: 'slider', min: 0, max: 0.6, step: 0.02, defaultValue: 0.2, advanced: true },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9, advanced: true },
  granularityParam(),
];

/**
 * Dot Gain Gradient — a smooth halftone tonal ramp that demonstrates "dot gain",
 * the press behaviour where ink dots print larger than specified. A clean linear
 * gradient drives dot size, then a dot-gain curve bulges the midtone dots, so the
 * ramp darkens faster than linear — the calibration-wedge look of a press sheet.
 */
// scheme-mode: minimal-2 — bg paper + single ink color for the gradient wedge
export const dotGainGradient: PatternGenerator = {
  name: 'dot-gain-gradient',
  displayName: 'Dot Gain Gradient',
  description: 'Halftone tonal ramp with a dot-gain curve bulging the midtone dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'dotSpacing') / granularity;
    const gradientDir = getParam(options, paramDefs, 'gradientDir');
    const dotGain = getParam(options, paramDefs, 'dotGain');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');

    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const [r, g, b] = hexToRgb(ink);
    ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;

    const maxRadius = spacing * 0.62;
    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    // Unconditional non-empty guard.
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(0.6, maxRadius), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing;
        const cy = row * spacing;
        if (cx < -maxRadius || cx > width + maxRadius || cy < -maxRadius || cy > height + maxRadius) continue;

        let t: number;
        if (gradientDir === 1) t = 1 - cy / height;
        else if (gradientDir === 2) t = cx / width;
        else if (gradientDir === 3) t = 1 - cx / width;
        else t = cy / height;
        t = Math.max(0, Math.min(1, t));

        // Dot gain: midtones bulge via a sin hump added to the linear ramp.
        const gain = dotGain * Math.sin(t * Math.PI);
        const tone = Math.min(1, t + gain);
        const radius = maxRadius * tone;
        if (radius < 0.3) continue;

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
