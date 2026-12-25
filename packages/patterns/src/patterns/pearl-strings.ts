import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'beadSpacing',
    label: 'Bead Spacing',
    type: 'slider',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'waveAmplitude',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 0,
    max: 30,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'rowGapRatio',
    label: 'Row Gap',
    type: 'slider',
    min: 2,
    max: 6,
    step: 0.2,
    defaultValue: 3.5,
  },
  granularityParam(),
];

/**
 * Pearl Strings — horizontal rows of evenly spaced small circles strung
 * like pearl necklaces, each row gently undulating with a sine wave.
 */
// scheme-mode: semantic
export const pearlStrings: PatternGenerator = {
  name: 'pearl-strings',
  displayName: 'Pearl Strings',
  description: 'Horizontal strings of evenly spaced pearls in gently waving rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSpacing = getParam(options, paramDefs, 'beadSpacing');
    const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
    const rowGapRatio = getParam(options, paramDefs, 'rowGapRatio');
    const spacing = baseSpacing / granularity;

    const rowGap = spacing * rowGapRatio;
    const pearlRadius = Math.max(0.5, spacing * 0.32);
    const amp = waveAmplitude / granularity;

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / rowGap) + 4;

    // Anchor both axes about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowGap);
    // Pearl X spacing differs from rowGap; center it independently.
    const { ox: oxPearl } = centeredGridOrigin(width, height, spacing);

    for (let row = -2; row < rows; row++) {
      // Per-row phase + color, consumed unconditionally for PRNG stability.
      const phase = rand() * Math.PI * 2;
      const color = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const rowY = row * rowGap + oy + rowGap / 2;
      const freq = (Math.PI * 2) / (spacing * 8);

      ctx.fillStyle = color;
      for (let col = -2; col < cols; col++) {
        const x = col * spacing + oxPearl + spacing / 2;
        const y = rowY + Math.sin(x * freq + phase) * amp;
        if (x < -pearlRadius || x > width + pearlRadius) continue;
        ctx.beginPath();
        ctx.arc(x, y, pearlRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
