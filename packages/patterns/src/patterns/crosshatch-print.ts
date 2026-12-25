import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'hatchSpacing', label: 'Hatch Spacing', type: 'slider', min: 4, max: 20, step: 1, defaultValue: 8 },
  { key: 'noiseScale', label: 'Tone Scale', type: 'slider', min: 0.004, max: 0.03, step: 0.001, defaultValue: 0.012 },
  { key: 'lineWidth', label: 'Line Width', type: 'slider', min: 0.5, max: 3, step: 0.1, defaultValue: 1.2, advanced: true },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85, advanced: true },
  granularityParam(),
];

// Four hatch passes, each adding density in progressively darker tones — the
// classic engraving/print crosshatch tonal ramp (one direction for lights, two
// crossed for mids, a third diagonal for darks, a fourth for the deepest shadow).
const HATCH_ANGLES = [0, 90, 45, 135];

/**
 * Crosshatch Print — engraving-style tonal shading built from layered hatch
 * lines. Each hatch direction is gated by a tone threshold, so light areas show
 * a single set of rules and dark areas accumulate all four crossed directions,
 * mimicking the line-shading of an etched print.
 */
// scheme-mode: minimal-2 — bg paper + single ink color for all hatch lines
export const crosshatchPrint: PatternGenerator = {
  name: 'crosshatch-print',
  displayName: 'Crosshatch Print',
  description: 'Engraving-style crosshatch shading with tone-gated layered hatch passes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'hatchSpacing') / granularity;
    const noiseScale = getParam(options, paramDefs, 'noiseScale') * granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');

    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const [r, g, b] = hexToRgb(ink);
    ctx.strokeStyle = `rgba(${r},${g},${b},${inkOpacity})`;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'butt';

    const diagonal = Math.sqrt(width * width + height * height);
    const lineCount = Math.ceil(diagonal / spacing) + 4;
    const step = Math.max(2, spacing * 0.45);
    const seg = Math.ceil(diagonal / step) + 4;

    // Unconditional non-empty guard.
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    HATCH_ANGLES.forEach((deg, layer) => {
      // Each successive hatch pass only draws where tone is dark enough.
      const threshold = (layer + 1) / (HATCH_ANGLES.length + 1);
      const a = (deg * Math.PI) / 180;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);

      for (let li = -Math.floor(lineCount / 2); li <= Math.floor(lineCount / 2); li++) {
        const perp = li * spacing;
        for (let si = -Math.floor(seg / 2); si <= Math.floor(seg / 2); si++) {
          const along = si * step;
          const dx = cosA * along - sinA * perp;
          const dy = sinA * along + cosA * perp;
          const cx = width / 2 + dx;
          const cy = height / 2 + dy;
          if (cx < -spacing || cx > width + spacing || cy < -spacing || cy > height + spacing) continue;

          const tone = 1 - (fbm(noise, cx * noiseScale, cy * noiseScale, 3) + 1) / 2; // darkness
          if (tone < threshold) continue;

          const hx = (cosA * step) / 2;
          const hy = (sinA * step) / 2;
          ctx.beginPath();
          ctx.moveTo(cx - hx, cy - hy);
          ctx.lineTo(cx + hx, cy + hy);
          ctx.stroke();
        }
      }
    });
  },
};
