import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Zigzag Amplitude',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * zigzag-color-sweep — a stack of filled zigzag stripes that hold their shape
 * while a color gradient sweeps DOWN through them, recoloring each band in turn
 * as the sweep front passes.
 *
 * Motion: each band's color is sampled at a gradient coordinate offset by
 * loopPhase, so the palette appears to scroll vertically through the static
 * zigzag geometry. Geometry never moves — distinct from marching/scroll.
 */
// scheme-mode: gradient — bands sample a moving position along the palette ramp
export const zigzagColorSweep: PatternGenerator = {
  name: 'zigzag-color-sweep',
  displayName: 'Zigzag Color Sweep',
  description: 'Stacked zigzag stripes that stay still while a color gradient sweeps downward through them, recoloring each band as it passes',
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
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales band height and tooth width together.
    const wavelength = Math.max(12, Math.round(44 / granularity));
    const bandPitch = amplitude + Math.max(6, Math.round(16 / granularity));

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const sweep = phase / (2 * Math.PI); // 0..1 per cycle

    const sampleColor = (t: number): string => {
      const u = ((t % 1) + 1) % 1;
      const scaled = u * palette.length;
      const lo = Math.floor(scaled) % palette.length;
      const hi = (lo + 1) % palette.length;
      return lerpColor(palette[lo], palette[hi], scaled - Math.floor(scaled));
    };

    const bands = Math.ceil(height / bandPitch) + 4;
    const steps = Math.ceil(width / (wavelength / 2)) + 4;
    for (let b = -2; b < bands; b++) {
      const baseY = b * bandPitch;
      const gradT = b / Math.max(4, bands) + sweep;
      ctx.fillStyle = sampleColor(gradT);
      ctx.beginPath();
      ctx.moveTo(-wavelength, baseY + bandPitch + amplitude);
      for (let s = -2; s <= steps; s++) {
        const x = s * (wavelength / 2);
        const y = baseY + (s % 2 === 0 ? 0 : amplitude);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width + wavelength, baseY + bandPitch + amplitude);
      ctx.closePath();
      ctx.fill();
    }
  },
};
