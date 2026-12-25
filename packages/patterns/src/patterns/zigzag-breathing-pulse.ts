import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'baseAmplitude',
    label: 'Base Amplitude',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'breatheCycles',
    label: 'Breathe Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * zigzag-breathing-pulse — static horizontal zigzag lines whose tooth amplitude
 * swells and shrinks in place, a smooth "breathing" pulse with no lateral drift.
 *
 * Motion: a cosine of the loop phase scales every tooth amplitude between a
 * minimum and the base amplitude; over the 4s loop the cosine completes an
 * integer number of cycles so the amplitude returns to its start (seamless).
 * Distinct from zigzag-amplitude-breathe by using fixed-line positions with a
 * per-line phase offset that makes the breathing ripple down the stack.
 */
// scheme-mode: indexed — each zigzag line takes a palette color by its row index
export const zigzagBreathingPulse: PatternGenerator = {
  name: 'zigzag-breathing-pulse',
  displayName: 'Zigzag Breathing Pulse',
  description: 'Rows of zigzag lines whose tooth height swells and contracts in place, a breathing ripple cascading down the stack',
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
    const baseAmplitude = getParam(options, paramDefs, 'baseAmplitude');
    const breatheCycles = Math.round(getParam(options, paramDefs, 'breatheCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the tooth wavelength: higher = shorter, denser teeth.
    const wavelength = Math.max(12, Math.round(44 / granularity));
    const rowPitch = baseAmplitude * 1.6 + 8;

    const phase = loopPhase(options.timeSec, 4, breatheCycles);

    ctx.lineWidth = Math.max(2, baseAmplitude * 0.35);
    ctx.lineJoin = 'miter';

    const rows = Math.ceil(height / rowPitch) + 2;
    const steps = Math.ceil(width / (wavelength / 2)) + 2;
    for (let r = -1; r < rows; r++) {
      const baseY = r * rowPitch;
      // Per-row phase offset makes the breathing wave travel down the stack.
      const rowPhase = phase + r * 0.7;
      // Amplitude oscillates between ~25% and 100% of base (always positive).
      const amp = baseAmplitude * (0.625 + 0.375 * Math.cos(rowPhase));
      ctx.strokeStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      for (let s = -1; s <= steps; s++) {
        const x = s * (wavelength / 2);
        const y = baseY + (s % 2 === 0 ? -amp / 2 : amp / 2);
        if (s === -1) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
