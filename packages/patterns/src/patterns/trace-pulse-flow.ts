import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lanes',
    label: 'Trace Lanes',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * trace-pulse-flow — a grid of PCB copper traces along which bright data pulses
 * travel, so each lane reads as an active signal line carrying current.
 *
 * Motion: pulses slide along their lane by an integer number of full lane-lengths
 * over the 4s loop (phase from loopPhase), so t=0 and t=4s land identically.
 */
// scheme-mode: indexed — base traces use one fg, travelling pulses another
export const tracePulseFlow: PatternGenerator = {
  name: 'trace-pulse-flow',
  displayName: 'Trace Pulse Flow',
  description: 'Copper PCB traces in a grid carry bright data pulses that glide along each lane like current racing down a signal line',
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

    const { width, height, rand } = options;
    const lanes = Math.round(getParam(options, paramDefs, 'lanes'));
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const traceColor = palette[0];
    const pulseColor = palette[1 % palette.length];

    const phase = loopPhase(options.timeSec, 4, flowCycles);
    const frac = phase / (2 * Math.PI);

    const cols = Math.max(2, Math.round(lanes * granularity));
    const laneW = width / cols;
    const traceW = Math.max(1, laneW * 0.18);

    // rand drives only structural choices: per-lane vertical wobble offset and
    // whether each lane has a stub branch. Fixed count per lane keeps PRNG stable.
    for (let c = 0; c < cols + 4; c++) {
      const x = c * laneW + laneW / 2;
      const branchY = rand() * height;
      const hasStub = rand() > 0.5;

      ctx.strokeStyle = traceColor;
      ctx.lineWidth = traceW;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();

      if (hasStub) {
        ctx.beginPath();
        ctx.moveTo(x, branchY);
        ctx.lineTo(x + laneW * 0.5, branchY);
        ctx.stroke();
      }

      // Travelling pulse: a short glowing dash sliding down the lane, offset per
      // lane so they form a diagonal flow front.
      const laneOffset = c / cols;
      const p = (frac + laneOffset) % 1;
      const pulseY = p * height;
      const pulseLen = height * 0.22;

      const grad = ctx.createLinearGradient(x, pulseY - pulseLen, x, pulseY + pulseLen);
      grad.addColorStop(0, withAlpha(pulseColor, 0));
      grad.addColorStop(0.5, pulseColor);
      grad.addColorStop(1, withAlpha(pulseColor, 0));
      ctx.strokeStyle = grad;
      ctx.lineWidth = traceW * 1.6;
      ctx.beginPath();
      ctx.moveTo(x, pulseY - pulseLen);
      ctx.lineTo(x, pulseY + pulseLen);
      ctx.stroke();
    }
  },
};
