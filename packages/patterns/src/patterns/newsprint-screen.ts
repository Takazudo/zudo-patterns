import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'dotSpacing', label: 'Dot Spacing', type: 'slider', min: 4, max: 18, step: 1, defaultValue: 7 },
  { key: 'noiseScale', label: 'Tone Scale', type: 'slider', min: 0.004, max: 0.03, step: 0.001, defaultValue: 0.014 },
  { key: 'contrast', label: 'Contrast', type: 'slider', min: 0.5, max: 3, step: 0.1, defaultValue: 1.6, advanced: true },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.5, max: 1, step: 0.05, defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Newsprint Screen — a coarse 45° single-ink halftone with the high-contrast,
 * gritty tonal response of cheap newspaper printing. A contrast curve crushes
 * the midtones so dots clamp quickly to solid or empty, giving the blocky,
 * low-fidelity look of a scanned newspaper photograph.
 */
// scheme-mode: minimal-2 — bg newsprint paper + single black-ink color
export const newsprintScreen: PatternGenerator = {
  name: 'newsprint-screen',
  displayName: 'Newsprint Screen',
  description: 'Coarse high-contrast 45° newspaper halftone with crushed midtones',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'dotSpacing') / granularity;
    const noiseScale = getParam(options, paramDefs, 'noiseScale') * granularity;
    const contrast = getParam(options, paramDefs, 'contrast');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');

    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const [r, g, b] = hexToRgb(ink);
    ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;

    const maxRadius = spacing * 0.62;
    const angle = (45 * Math.PI) / 180;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const diagonal = Math.sqrt(width * width + height * height);
    const extent = Math.ceil(diagonal / spacing) + 4;

    // Unconditional non-empty guard.
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(0.6, maxRadius), 0, Math.PI * 2);
    ctx.fill();

    for (let gy = -Math.floor(extent / 2); gy <= Math.floor(extent / 2); gy++) {
      for (let gx = -Math.floor(extent / 2); gx <= Math.floor(extent / 2); gx++) {
        const lx = gx * spacing;
        const ly = gy * spacing;
        const cx = width / 2 + lx * cosA - ly * sinA;
        const cy = height / 2 + lx * sinA + ly * cosA;
        if (cx < -maxRadius || cx > width + maxRadius || cy < -maxRadius || cy > height + maxRadius) continue;

        let tone = (fbm(noise, cx * noiseScale, cy * noiseScale, 3) + 1) / 2;
        // High-contrast S-curve around 0.5 crushes midtones (newspaper look).
        tone = 0.5 + Math.sign(tone - 0.5) * Math.pow(Math.abs(tone - 0.5) * 2, 1 / contrast) * 0.5;
        const radius = maxRadius * Math.max(0, Math.min(1, tone));
        if (radius < 0.3) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
