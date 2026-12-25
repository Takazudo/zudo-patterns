import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'spacing',
    label: 'Dot Spacing',
    type: 'slider',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'amplitude',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 2,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'wavelength',
    label: 'Wavelength',
    type: 'slider',
    min: 40,
    max: 300,
    step: 5,
    defaultValue: 120,
  },
  granularityParam(),
];

/**
 * Dot Wave Rows — rows of evenly spaced dots, each dot displaced
 * vertically by a shared sine wave so the rows ripple horizontally.
 */
// scheme-mode: semantic
export const dotWaveRows: PatternGenerator = {
  name: 'dot-wave-rows',
  displayName: 'Dot Wave Rows',
  description: 'Rows of dots displaced vertically by a sine wave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSpacing = getParam(options, paramDefs, 'spacing');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const wavelength = getParam(options, paramDefs, 'wavelength');
    const spacing = baseSpacing / granularity;

    const amp = amplitude / granularity;
    const wave = wavelength / granularity;
    const freq = (Math.PI * 2) / Math.max(1, wave);
    const dotRadius = Math.max(0.5, spacing * 0.3);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    // Center the dot lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    for (let row = -2; row < rows; row++) {
      // Per-row phase + color, consumed unconditionally.
      const phase = rand() * Math.PI * 2;
      const color = fgColors[wrapIndex(row, fgColors.length)];
      const rowY = row * spacing + spacing / 2 + oy;

      ctx.fillStyle = color;
      for (let col = -2; col < cols; col++) {
        const x = col * spacing + spacing / 2 + ox;
        const y = rowY + Math.sin(x * freq + phase) * amp;
        if (x < -dotRadius || x > width + dotRadius) continue;
        if (y < -dotRadius || y > height + dotRadius) continue;
        ctx.beginPath();
        ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
