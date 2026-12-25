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
    key: 'shiftCycles',
    label: 'Shift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * vertical-zigzag-shift — vertically-running zigzag columns (saw teeth pointing
 * left/right) that shift steadily DOWNWARD, the teeth flowing down each column
 * like a waterfall of zigzags.
 *
 * Motion: the vertical phase offset advances an integer number of tooth
 * wavelengths over the 4s loop so the teeth re-register seamlessly. Vertical
 * orientation + downward flow distinguishes this from the horizontal
 * marching-zigzag and from zigzag-vertical (which is static).
 */
// scheme-mode: indexed — alternating columns take consecutive palette colors
export const verticalZigzagShift: PatternGenerator = {
  name: 'vertical-zigzag-shift',
  displayName: 'Vertical Zigzag Shift',
  description: 'Vertical zigzag columns whose saw teeth stream steadily downward like a waterfall of zigzags',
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
    const shiftCycles = Math.round(getParam(options, paramDefs, 'shiftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the tooth wavelength (along the vertical axis).
    const wavelength = Math.max(10, Math.round(40 / granularity));
    const colPitch = Math.max(amplitude * 2 + 4, 18);

    const phase = loopPhase(options.timeSec, 4, shiftCycles);
    const shiftY = (phase / (2 * Math.PI)) * wavelength;

    ctx.lineWidth = Math.max(2, amplitude * 0.5);
    ctx.lineJoin = 'miter';

    const cols = Math.ceil(width / colPitch) + 4;
    const steps = Math.ceil(height / (wavelength / 2)) + 4;
    for (let cIdx = -2; cIdx < cols; cIdx++) {
      const baseX = cIdx * colPitch;
      ctx.strokeStyle = palette[((cIdx % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let s = -2; s <= steps; s++) {
        const y = s * (wavelength / 2) + shiftY;
        const x = baseX + (s % 2 === 0 ? -amplitude / 2 : amplitude / 2);
        if (s === -2) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
