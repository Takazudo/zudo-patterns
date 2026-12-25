import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Zigzag Amplitude',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * marching-zigzag — horizontal zigzag bands that march sideways, every band
 * sliding to the right by an integer number of zigzag wavelengths per loop.
 *
 * Motion: the horizontal phase offset advances a whole-number of wavelengths
 * over 4s, so the saw teeth re-register exactly at t=4s (seamless), distinct
 * from chevron-scroll's vertical conveyor.
 */
// scheme-mode: indexed — alternating bands take consecutive palette colors
export const marchingZigzag: PatternGenerator = {
  name: 'marching-zigzag',
  displayName: 'Marching Zigzag',
  description: 'Horizontal zigzag bands that slide sideways in lockstep, the saw teeth marching steadily to the right',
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
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the zigzag wavelength: higher = shorter teeth, more of them.
    const wavelength = Math.max(10, Math.round(40 / granularity));
    const bandPitch = Math.max(amplitude * 2 + 4, 18);

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const marchX = (phase / (2 * Math.PI)) * wavelength;

    ctx.lineWidth = Math.max(2, amplitude * 0.5);
    ctx.lineJoin = 'miter';

    const bands = Math.ceil(height / bandPitch) + 4;
    const steps = Math.ceil(width / (wavelength / 2)) + 4;
    for (let b = -2; b < bands; b++) {
      const baseY = b * bandPitch;
      ctx.strokeStyle = palette[((b % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let s = -2; s <= steps; s++) {
        const x = s * (wavelength / 2) + marchX;
        const y = baseY + (s % 2 === 0 ? -amplitude / 2 : amplitude / 2);
        if (s === -2) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
