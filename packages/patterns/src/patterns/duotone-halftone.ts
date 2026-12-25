import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'dotSpacing', label: 'Dot Spacing', type: 'slider', min: 5, max: 22, step: 1, defaultValue: 11 },
  { key: 'noiseOctaves', label: 'Tone Detail', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 3 },
  { key: 'splitPoint', label: 'Tone Split', type: 'slider', min: 0.3, max: 0.7, step: 0.02, defaultValue: 0.5, advanced: true },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8, advanced: true },
  granularityParam(),
];

/**
 * Duotone Halftone — a single halftone screen inked in two colors: shadow dots
 * print in one spot ink and highlight dots in a second, the way a duotone photo
 * maps the tonal range across two plates. One shared dot grid, two inks split by
 * a tone threshold, giving the rich two-color halftone of art-book printing.
 */
// scheme-mode: semantic — bg paper + two duotone inks from fg pool
export const duotoneHalftone: PatternGenerator = {
  name: 'duotone-halftone',
  displayName: 'Duotone Halftone',
  description: 'Single halftone screen split across two spot inks by tone (duotone print)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'dotSpacing') / granularity;
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
    const splitPoint = getParam(options, paramDefs, 'splitPoint');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
    const noiseScale = 0.006 * granularity;

    const shadowInk = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const highlightInk = fgColors[(Math.floor(rand() * fgColors.length) + 2) % fgColors.length];
    const [sr, sg, sb] = hexToRgb(shadowInk);
    const [hr, hg, hb] = hexToRgb(highlightInk);
    const shadowFill = `rgba(${sr},${sg},${sb},${inkOpacity})`;
    const highlightFill = `rgba(${hr},${hg},${hb},${inkOpacity})`;

    const maxRadius = spacing * 0.5;
    const angle = (45 * Math.PI) / 180;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const diagonal = Math.sqrt(width * width + height * height);
    const extent = Math.ceil(diagonal / spacing) + 4;

    // Unconditional non-empty guard.
    ctx.fillStyle = shadowFill;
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

        const tone = (fbm(noise, cx * noiseScale, cy * noiseScale, noiseOctaves) + 1) / 2;
        // Distance from the split drives dot size; side of split picks the ink.
        const isShadow = tone < splitPoint;
        const intensity = isShadow ? (splitPoint - tone) / splitPoint : (tone - splitPoint) / (1 - splitPoint);
        const radius = maxRadius * intensity;
        if (radius < 0.3) continue;

        ctx.fillStyle = isShadow ? shadowFill : highlightFill;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
