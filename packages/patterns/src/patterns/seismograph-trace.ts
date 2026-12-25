import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'channels',
    label: 'Trace Channels',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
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
 * seismograph-trace — stacked horizontal seismograph channels, each a flat
 * baseline that erupts into a wavetrain burst when a travelling "quake" packet
 * sweeps across it. The localized envelope migrates left-to-right and down the
 * stack, so each channel spikes in turn like a multi-station seismogram.
 *
 * Motion: the burst-envelope centre and the carrier phase both advance a whole
 * number of cycles over the 4s loop (loopPhase), so the traces at t=0 equal t=4s.
 */
// scheme-mode: indexed — each channel trace takes the next fgColor
export const seismographTrace: PatternGenerator = {
  name: 'seismograph-trace',
  displayName: 'Seismograph Trace',
  description: 'Stacked seismograph channels whose flat baselines erupt into wavetrain bursts as a travelling quake envelope sweeps across and down the stack, each station spiking in turn',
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
    const channels = Math.round(getParam(options, paramDefs, 'channels'));
    const travelCycles = Math.round(getParam(options, paramDefs, 'travelCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, travelCycles);
    const t01 = phase / (Math.PI * 2);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const laneH = height / channels;
    // granularity scales the sample resolution and the carrier wavelength.
    const samples = Math.max(80, Math.floor(160 * granularity));
    const dx = width / samples;
    const carrierK = (Math.PI * 2 * 8 * granularity) / width;
    const amp = laneH * 0.42;
    const burstWidth = width * 0.18;

    ctx.lineWidth = Math.max(1, 1.6 * granularity);

    for (let c = 0; c < channels; c++) {
      const baseline = (c + 0.5) * laneH;
      const color = palette[c % palette.length];

      // Faint baseline guide.
      ctx.strokeStyle = withAlpha(color, 0.18);
      ctx.beginPath();
      ctx.moveTo(0, baseline);
      ctx.lineTo(width, baseline);
      ctx.stroke();

      // The quake packet reaches lower channels slightly later (down the stack).
      const lag = (c / channels) * 0.35;
      const center = ((t01 + lag) % 1) * (width + burstWidth * 2) - burstWidth;

      ctx.strokeStyle = color;
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const x = i * dx;
        // Gaussian-ish travelling envelope.
        const d = (x - center) / burstWidth;
        const env = Math.exp(-d * d * 1.6);
        const y = baseline + Math.sin(x * carrierK - phase * 6) * amp * env;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
