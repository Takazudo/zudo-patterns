import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of wave-line pairs down the canvas at granularity 1.
  { type: 'slider', key: 'pairCount', label: 'Pair Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Vertical amplitude as a fraction of pair spacing.
  { type: 'slider', key: 'amplitude', label: 'Amplitude', min: 0.1, max: 0.9, step: 0.02, defaultValue: 0.45 },
  // Number of wave cycles across the canvas width.
  { type: 'slider', key: 'frequency', label: 'Frequency', min: 1, max: 6, step: 0.5, defaultValue: 3 },
  // Stroke width of each wave line in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 5, step: 0.5, defaultValue: 2.5 },
  // Granularity scales the pair spacing (tiling).
  granularityParam({ label: 'Spacing' }),
];

/**
 * Double Wave Interleave — pairs of counter-phase sine lines that cross and
 * weave, forming an interlaced double-wave lattice.
 */
// scheme-mode: semantic — bg + two interleaving fg wave colors
export const doubleWaveInterleave: PatternGenerator = {
  name: 'double-wave-interleave',
  displayName: 'Double Wave Interleave',
  description: 'Pairs of counter-phase sine lines that cross and weave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const pairCount = Math.round(getParam(options, paramDefs, 'pairCount'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const frequency = getParam(options, paramDefs, 'frequency');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    ctx.lineWidth = lineWidth;

    const spacing = (height / pairCount) * granularity;
    const amp = spacing * amplitude;
    const rows = Math.ceil(height / spacing) + 4;
    const omega = (frequency * 2 * Math.PI) / Math.max(1, width);
    const step = Math.max(2, Math.floor(width / 160));

    const colorA = fgColors[pick % fgColors.length];
    const colorB = fgColors[(pick + 2) % fgColors.length];

    for (let row = -2; row < rows; row++) {
      const baseY = row * spacing;
      for (let lane = 0; lane < 2; lane++) {
        const sign = lane === 0 ? 1 : -1;
        ctx.strokeStyle = lane === 0 ? colorA : colorB;
        ctx.beginPath();
        for (let x = -step; x <= width + step; x += step) {
          const y = baseY + Math.sin(x * omega) * amp * sign;
          if (x === -step) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
