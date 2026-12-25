import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Field Resolution',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'contrast',
    label: 'Tonal Contrast',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  // Granularity multiplies the noise sampling scale (Noise-based contract).
  granularityParam({ label: 'Noise Granularity' }),
];

/**
 * Duotone field — a soft two-tone tonal map driven by smooth noise, mapping
 * shadows to one palette color and highlights to another. A broad positional
 * ramp is folded into the noise so the field always spans its full tonal
 * range even at tiny sizes.
 */
// scheme-mode: minimal-2 — shadow + highlight fg tones from palette
export const duotoneFoundationField: PatternGenerator = {
  name: 'duotone-foundation-field',
  displayName: 'Duotone Foundation Field',
  description: 'Soft two-tone tonal map driven by smooth noise',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cells = Math.max(4, Math.round(getParam(options, paramDefs, 'cells')));
    const contrast = getParam(options, paramDefs, 'contrast');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Shadow + highlight endpoints; consume rand() unconditionally.
    const shadowIdx = Math.floor(rand() * fgColors.length);
    const lightIdx = Math.floor(rand() * fgColors.length);
    const shadow = fgColors[shadowIdx % fgColors.length];
    const light = fgColors[(lightIdx + 1) % fgColors.length];

    const noise = createNoise2D(rand);
    const noiseScale = 2.2 * granularity;

    const cellW = width / cells;
    const cellH = height / cells;

    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const u = (cx + 0.5) / cells;
        const v = (cy + 0.5) / cells;
        // Noise in [-1,1] → [0,1], plus a broad positional ramp so the field
        // always spans its full range regardless of canvas size.
        const n = (noise(u * noiseScale, v * noiseScale) + 1) / 2;
        const ramp = (u + v) * 0.5;
        let t = n * contrast + ramp * (1 - contrast);
        t = Math.min(1, Math.max(0, t));
        ctx.fillStyle = lerpColor(shadow, light, t);
        ctx.fillRect(
          Math.floor(cx * cellW),
          Math.floor(cy * cellH),
          Math.ceil(cellW) + 1,
          Math.ceil(cellH) + 1,
        );
      }
    }
  },
};
