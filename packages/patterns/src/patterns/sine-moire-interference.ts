import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Two families of horizontal sine waves at slightly different frequencies create
  // a moiré beat. waveCount = number of stacked sine lines.
  { type: 'slider', key: 'waveCount', label: 'Wave Count', min: 12, max: 60, step: 1, defaultValue: 32 },
  // Spatial frequency of the sine modulation (cycles across the canvas).
  { type: 'slider', key: 'frequency', label: 'Frequency', min: 1, max: 10, step: 0.25, defaultValue: 4 },
  // Frequency detune between the two wave families — drives the moiré beat.
  { type: 'slider', key: 'detune', label: 'Detune', min: 0.05, max: 1, step: 0.05, defaultValue: 0.3 },
  // Sine amplitude as a fraction of line spacing.
  { type: 'slider', key: 'amplitude', label: 'Amplitude', min: 0.2, max: 2, step: 0.1, defaultValue: 0.8 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 3, step: 0.1, defaultValue: 1.2 },
  // granularity (pgen#2095, B-type) scales the sine wavelength about the canvas center.
  granularityParam(),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
];

/**
 * Sine moiré interference — two stacks of sinusoidal lines at detuned frequencies
 * overlaid so their crossings produce the rippling moiré beat pattern. Granularity
 * stretches the spatial frequency about the canvas center.
 */
// scheme-mode: semantic — bg + two detuned sine families from fg pool
export const sineMoireInterference: PatternGenerator = {
  name: 'sine-moire-interference',
  displayName: 'Sine Moiré Interference',
  description: 'Two detuned sine-wave stacks overlaid into a rippling moiré beat',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const waveCount = getParam(options, paramDefs, 'waveCount');
    const frequency = getParam(options, paramDefs, 'frequency');
    const detune = getParam(options, paramDefs, 'detune');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const n = Math.round(waveCount);
    const spacing = (height / (n + 1));
    // Granularity stretches the spatial wavelength (fewer cycles when > 1).
    const cycles = frequency / granularity;
    const amp = amplitude * spacing;
    const xstep = Math.max(1, Math.floor(width / 240));

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.5, lineWidth);

    // Two detuned families, each its own palette color.
    for (let fam = 0; fam < 2; fam++) {
      const famFreq = cycles * (fam === 0 ? 1 : 1 + detune);
      const phase = rand() * Math.PI * 2; // per-family phase — consumed unconditionally
      const color = fgColors[(fam + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.25);
      ctx.strokeStyle = withAlpha(color, alpha);
      for (let line = 0; line < n; line++) {
        const baseY = (line + 1) * spacing;
        ctx.beginPath();
        for (let x = 0; x <= width; x += xstep) {
          const y = baseY + amp * Math.sin((x / width) * Math.PI * 2 * famFreq + phase + line * 0.15);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
