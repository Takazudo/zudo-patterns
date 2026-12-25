import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'lineSpacing', label: 'Line Spacing', type: 'slider', min: 4, max: 22, step: 1, defaultValue: 9 },
  { key: 'screenAngle', label: 'Screen Angle', type: 'slider', min: 0, max: 90, step: 1, defaultValue: 45 },
  { key: 'dutyBias', label: 'Tone Bias', type: 'slider', min: -0.3, max: 0.3, step: 0.02, defaultValue: 0, advanced: true },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Diagonal Line Screen — a tonal line screen where solid parallel diagonal bars
 * vary in thickness (duty cycle) according to a tone field. Continuous ruled
 * lines rather than discrete dots: the dark/light proportion of each ruling band
 * tracks the underlying gradient, the classic "line conversion" print effect.
 */
// scheme-mode: minimal-2 — bg paper + single ink color for the ruling
export const diagonalLineScreen: PatternGenerator = {
  name: 'diagonal-line-screen',
  displayName: 'Diagonal Line Screen',
  description: 'Tonal ruling of diagonal bars whose thickness tracks the underlying gradient',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'lineSpacing') / granularity;
    const angleRad = (getParam(options, paramDefs, 'screenAngle') * Math.PI) / 180;
    const dutyBias = getParam(options, paramDefs, 'dutyBias');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
    const noiseScale = 0.008 * granularity;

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
    const maxW = spacing * 0.95;

    // Unconditional non-empty guard.
    ctx.lineWidth = Math.max(0.6, maxW * 0.5);
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    for (let li = -Math.floor(lineCount / 2); li <= Math.floor(lineCount / 2); li++) {
      const perp = li * spacing;
      for (let si = -Math.floor(seg / 2); si <= Math.floor(seg / 2); si++) {
        const along = si * step;
        const dx = cosA * along - sinA * perp;
        const dy = sinA * along + cosA * perp;
        const cx = width / 2 + dx;
        const cy = height / 2 + dy;
        if (cx < -spacing || cx > width + spacing || cy < -spacing || cy > height + spacing) continue;

        const tone = (fbm(noise, cx * noiseScale, cy * noiseScale, 3) + 1) / 2 + dutyBias;
        const lw = maxW * Math.max(0, Math.min(1, tone));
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
