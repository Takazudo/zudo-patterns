import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'dotSpacing', label: 'Dot Spacing', type: 'slider', min: 4, max: 24, step: 1, defaultValue: 10 },
  { key: 'screenAngle', label: 'Screen Angle', type: 'slider', min: 0, max: 90, step: 1, defaultValue: 45 },
  { key: 'noiseOctaves', label: 'Tone Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 3 },
  { key: 'dotRadiusFrac', label: 'Max Dot Size', type: 'slider', min: 0.2, max: 0.75, step: 0.01, defaultValue: 0.55, advanced: true },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85, advanced: true },
  granularityParam(),
];

/**
 * Halftone Dot Shade — a single-ink halftone screen whose dot sizes are driven
 * by a smooth tonal field, the way a printed photo shades from highlight to shadow.
 * Dots swell in the dark regions and shrink to nothing in the highlights.
 */
// scheme-mode: semantic — bg + single ink color from fg pool
export const halftoneDotShade: PatternGenerator = {
  name: 'halftone-dot-shade',
  displayName: 'Halftone Dot Shade',
  description: 'Single-ink halftone screen shading from highlight to shadow with swelling dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'dotSpacing') / granularity;
    const angleRad = (getParam(options, paramDefs, 'screenAngle') * Math.PI) / 180;
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
    const dotRadiusFrac = getParam(options, paramDefs, 'dotRadiusFrac');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
    const noiseScale = 0.006 * granularity;

    const maxRadius = spacing * dotRadiusFrac;
    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const [r, g, b] = hexToRgb(ink);
    ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;

    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const diagonal = Math.sqrt(width * width + height * height);
    const extent = Math.ceil(diagonal / spacing) + 4;

    // Guarantee a non-empty render even on tiny canvases.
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
        const radius = maxRadius * tone;
        if (radius < 0.3) continue;

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
