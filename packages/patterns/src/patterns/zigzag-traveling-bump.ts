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
    key: 'travelCycles',
    label: 'Travel Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * zigzag-traveling-bump — a stack of zigzag lines, each carrying a localized
 * bright "bump" that rides along its own path from left to right, so a glowing
 * pulse appears to travel down the wire of every zigzag.
 *
 * Motion: a Gaussian highlight window centered at an x-position that advances
 * across the canvas per loop, applied per vertex; neighboring rows are phase-
 * offset so the bumps cascade. Highlight TRAVELS along a fixed path — distinct
 * from chevron-traveling-wave's diagonal crest over a static grid.
 */
// scheme-mode: monochrome-blend — a dim base wire lit by a traveling glow tint
export const zigzagTravelingBump: PatternGenerator = {
  name: 'zigzag-traveling-bump',
  displayName: 'Zigzag Traveling Bump',
  description: 'Stacked zigzag wires each carrying a glowing bump that rides left-to-right along its path, the pulses cascading row to row',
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
    const travelCycles = Math.round(getParam(options, paramDefs, 'travelCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const base = palette[0];
    const glow = palette[1 % palette.length];

    // Granularity scales tooth wavelength and segment sampling density.
    const wavelength = Math.max(12, Math.round(44 / granularity));
    const bandPitch = amplitude + Math.max(8, Math.round(16 / granularity));
    const seg = Math.max(3, Math.round(wavelength / 6));

    const phase = loopPhase(options.timeSec, 4, travelCycles);
    // Bump center sweeps 0..width per cycle.
    const sweepFrac = phase / (2 * Math.PI);
    const sigma = width * 0.12;

    ctx.lineWidth = Math.max(2, amplitude * 0.35);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const bands = Math.ceil(height / bandPitch) + 4;
    for (let b = -2; b < bands; b++) {
      const baseY = b * bandPitch;
      // Each row's bump lags so pulses cascade down the stack.
      const center = (((sweepFrac + b * 0.12) % 1) + 1) % 1 * width;
      const xs: number[] = [];
      for (let x = -wavelength; x <= width + wavelength; x += seg) xs.push(x);

      for (let i = 0; i < xs.length - 1; i++) {
        const x0 = xs[i];
        const x1 = xs[i + 1];
        const y0 = baseY + triWave(x0, wavelength) * amplitude;
        const y1 = baseY + triWave(x1, wavelength) * amplitude;
        const mid = (x0 + x1) / 2;
        const d = Math.abs(mid - center);
        const lum = Math.exp(-(d * d) / (2 * sigma * sigma));
        ctx.strokeStyle = lerpColor(base, glow, lum);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }
  },
};

/** Triangle wave in [-0.5, 0.5] with the given period — the zigzag path. */
function triWave(x: number, period: number): number {
  const t = ((x % period) + period) % period / period; // 0..1
  return (t < 0.5 ? t * 2 : 2 - t * 2) - 0.5;
}
