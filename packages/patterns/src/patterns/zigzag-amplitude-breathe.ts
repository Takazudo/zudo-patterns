import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'maxAmplitude',
    label: 'Max Amplitude',
    min: 8,
    max: 26,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * zigzag-amplitude-breathe — stationary zigzag rows whose peak-to-trough
 * amplitude swells and shrinks rhythmically, like the pattern is breathing in
 * place without translating.
 *
 * Motion: amplitude follows a cosine of loopPhase so the teeth flatten and
 * sharpen; no horizontal/vertical drift, which sets it apart from the marching
 * and scrolling members.
 */
// scheme-mode: indexed — successive rows cycle through palette colors
export const zigzagAmplitudeBreathe: PatternGenerator = {
  name: 'zigzag-amplitude-breathe',
  displayName: 'Zigzag Amplitude Breathe',
  description: 'In-place zigzag rows whose teeth swell tall then flatten in a rhythmic breathing pulse, with no horizontal drift',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const maxAmplitude = getParam(options, paramDefs, 'maxAmplitude');
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the zigzag wavelength: higher = tighter teeth.
    const wavelength = Math.max(10, Math.round(38 / granularity));
    const rowPitch = maxAmplitude + 8;

    const phase = loopPhase(options.timeSec, 4, breathCycles);
    // Amplitude oscillates between 25% and 100% of max — the "breath".
    const amp = maxAmplitude * (0.625 - 0.375 * Math.cos(phase));

    ctx.lineWidth = Math.max(2, wavelength * 0.12);
    ctx.lineJoin = 'miter';

    const rows = Math.ceil(height / rowPitch) + 4;
    const steps = Math.ceil(width / (wavelength / 2)) + 4;
    for (let r = -2; r < rows; r++) {
      const baseY = r * rowPitch;
      ctx.strokeStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let s = -2; s <= steps; s++) {
        const x = s * (wavelength / 2);
        const y = baseY + (s % 2 === 0 ? -amp / 2 : amp / 2);
        if (s === -2) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
