import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    // Frequency of the first travelling sine across the canvas width.
    key: 'freqA',
    label: 'Wave Frequency A',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    // Frequency of the second sine — its beat against A produces the interference bands.
    key: 'freqB',
    label: 'Wave Frequency B',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 4.5,
  },
  {
    // Vertical sway of each band as a fraction of band height.
    key: 'amplitude',
    label: 'Amplitude',
    type: 'slider',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Twin Sine Interference Bands — two superimposed sine fields of different
 * frequencies sum into a single undulating band edge whose envelope swells and
 * pinches where the waves reinforce and cancel (a beat-frequency moiré). The
 * filled horizontal bands ride that combined wave, giving rolling swell rows
 * that breathe wider and narrower across the canvas.
 */
// scheme-mode: semantic — bg + interference band fills from fg pool
export const twinSineInterferenceBands: PatternGenerator = {
  name: 'twin-sine-interference-bands',
  displayName: 'Twin Sine Interference Bands',
  description:
    'Two superimposed sine waves of differing frequency beat against each other so the filled swell bands swell and pinch where the waves reinforce and cancel, an undulating interference moiré.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bandCount')));
    const freqA = getParam(options, paramDefs, 'freqA');
    const freqB = getParam(options, paramDefs, 'freqB');
    const amplitude = getParam(options, paramDefs, 'amplitude');

    // Band height scaled by granularity (higher = taller, fewer visible bands).
    const bandHeight = (height / bandCount) / granularity;
    const amp = bandHeight * amplitude;

    const rows = Math.ceil(height / bandHeight) + 4;
    // Anchor band phase about the canvas center for symmetric granularity growth.
    const { oy } = centeredGridOrigin(width, height, bandHeight);

    // Horizontal sampling step — fine enough for a smooth wave edge.
    const stepX = Math.max(2, width / 240);

    // Per-band phase offset, consumed unconditionally for PRNG stability.
    const bandPhase: number[] = [];
    for (let row = -2; row < rows; row++) {
      bandPhase.push(rand() * Math.PI * 2);
    }
    const baseColorIdx = Math.floor(rand() * fgColors.length);

    const waveAt = (x: number, phase: number): number => {
      const nx = x / width;
      // Sum of two sines of different frequency → interference / beat envelope.
      return (
        amp * 0.5 * Math.sin(nx * Math.PI * 2 * freqA + phase) +
        amp * 0.5 * Math.sin(nx * Math.PI * 2 * freqB + phase)
      );
    };

    for (let row = -2; row < rows; row++) {
      const baseY = row * bandHeight + oy;
      const phase = bandPhase[row + 2];
      const color = fgColors[wrapIndex(baseColorIdx + row, fgColors.length)];

      ctx.fillStyle = color;
      ctx.beginPath();
      // Top edge: the interference wave swept left → right.
      ctx.moveTo(-stepX, baseY + waveAt(-stepX, phase));
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        ctx.lineTo(x, baseY + waveAt(x, phase));
      }
      // Bottom edge: next band's top wave swept back right → left, closing the band fill.
      const nextBaseY = baseY + bandHeight;
      const nextPhase = bandPhase[Math.min(row + 3, bandPhase.length - 1)];
      for (let x = width + stepX; x >= -stepX; x -= stepX) {
        ctx.lineTo(x, nextBaseY + waveAt(x, nextPhase));
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
