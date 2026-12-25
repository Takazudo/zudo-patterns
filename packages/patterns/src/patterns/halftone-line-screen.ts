import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'lineSpacing', label: 'Line Spacing', type: 'slider', min: 4, max: 24, step: 1, defaultValue: 9 },
  { key: 'screenAngle', label: 'Screen Angle', type: 'slider', min: 0, max: 90, step: 1, defaultValue: 30 },
  { key: 'noiseOctaves', label: 'Tone Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 3 },
  { key: 'maxWidthFrac', label: 'Max Line Width', type: 'slider', min: 0.2, max: 0.95, step: 0.01, defaultValue: 0.8, advanced: true },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9, advanced: true },
  granularityParam(),
];

/**
 * Halftone Line Screen — a line-based halftone where each parallel stripe's
 * thickness is modulated by a tonal field. Wide bands in the shadows, hairlines
 * in the highlights, drawn as short variable-width segments along each rule.
 */
// scheme-mode: semantic — bg + single ink color from fg pool
export const halftoneLineScreen: PatternGenerator = {
  name: 'halftone-line-screen',
  displayName: 'Halftone Line Screen',
  description: 'Line-based halftone screen with stripe thickness modulated by tone',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'lineSpacing') / granularity;
    const angleRad = (getParam(options, paramDefs, 'screenAngle') * Math.PI) / 180;
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
    const maxWidthFrac = getParam(options, paramDefs, 'maxWidthFrac');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
    const noiseScale = 0.006 * granularity;

    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const [r, g, b] = hexToRgb(ink);
    ctx.strokeStyle = `rgba(${r},${g},${b},${inkOpacity})`;
    ctx.lineCap = 'butt';

    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const diagonal = Math.sqrt(width * width + height * height);
    const lineCount = Math.ceil(diagonal / spacing) + 4;
    const step = Math.max(2, spacing * 0.5);
    const seg = Math.ceil(diagonal / step) + 4;
    const maxW = spacing * maxWidthFrac;

    // Unconditional non-empty guard.
    ctx.lineWidth = Math.max(0.6, maxW);
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    for (let li = -Math.floor(lineCount / 2); li <= Math.floor(lineCount / 2); li++) {
      const perp = li * spacing;
      for (let si = -Math.floor(seg / 2); si <= Math.floor(seg / 2); si++) {
        const along = si * step;
        // Point on the rotated rule grid: along the line direction + perpendicular offset.
        const dx = cosA * along - sinA * perp;
        const dy = sinA * along + cosA * perp;
        const cx = width / 2 + dx;
        const cy = height / 2 + dy;
        if (cx < -spacing || cx > width + spacing || cy < -spacing || cy > height + spacing) continue;

        const tone = (fbm(noise, cx * noiseScale, cy * noiseScale, noiseOctaves) + 1) / 2;
        const lw = maxW * tone;
        if (lw < 0.3) continue;

        const hx = (cosA * step) / 2;
        const hy = (sinA * step) / 2;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(cx - hx, cy - hy);
        ctx.lineTo(cx + hx, cy + hy);
        ctx.stroke();
      }
    }
  },
};
