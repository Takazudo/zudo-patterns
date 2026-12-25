import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'traces',
    label: 'Trace Count',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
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
 * oscilloscope-pulse — stacked Lissajous oscilloscope traces drawn on a faint
 * graticule. Each glowing trace's frequency ratio and amplitude breathe over
 * the loop, so the looping curves morph between figure-eights and ellipses like
 * a live scope responding to a changing signal.
 *
 * Motion: the X/Y phase of every trace advances a whole number of cycles across
 * the 4s loop (loopPhase), so the curve at t=0 matches t=4s exactly.
 */
// scheme-mode: indexed — each trace takes the next fgColor
export const oscilloscopePulse: PatternGenerator = {
  name: 'oscilloscope-pulse',
  displayName: 'Oscilloscope Pulse',
  description: 'Stacked glowing Lissajous oscilloscope traces over a faint graticule whose frequency ratios and amplitudes breathe, morphing the looping curves between figure-eights and ellipses',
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
    const traces = Math.round(getParam(options, paramDefs, 'traces'));
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, sweepCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Faint graticule grid — granularity scales line spacing.
    const gridStep = Math.max(8, (Math.min(width, height) / 8) / granularity);
    ctx.lineWidth = 1;
    ctx.strokeStyle = withAlpha(palette[palette.length - 1], 0.18);
    for (let gx = gridStep; gx < width; gx += gridStep) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
    }
    for (let gy = gridStep; gy < height; gy += gridStep) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(width, gy);
      ctx.stroke();
    }

    const cx = width / 2;
    const cy = height / 2;
    const ampX = width * 0.4;
    const ampY = height * 0.4;
    const steps = Math.max(120, Math.floor(240 * granularity));

    for (let t = 0; t < traces; t++) {
      const color = palette[t % palette.length];
      // Integer frequency ratios per trace keep the curve closed and looping.
      const fx = 1 + (t % 3);
      const fy = 2 + ((t + 1) % 3);
      const tracePhase = phase + (t / Math.max(1, traces)) * Math.PI * 2;
      // Amplitude breathes with the loop phase but stays seamless.
      const breathe = 0.75 + 0.25 * Math.sin(phase + t);

      ctx.lineWidth = Math.max(1.5, 2.4 * granularity);
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = (i / steps) * Math.PI * 2;
        const x = cx + Math.sin(u * fx + tracePhase) * ampX * breathe;
        const y = cy + Math.sin(u * fy) * ampY * breathe;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
