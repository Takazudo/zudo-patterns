import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spikes',
    label: 'Crystal Spikes',
    min: 5,
    max: 14,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'bloomCycles',
    label: 'Bloom Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * growing-crystal-bloom — radial crystal spikes that grow outward from the
 * centre, lengthening and then resetting, like a crystal cluster nucleating.
 *
 * Motion: each spike's length follows a sawtooth of the loop phase, growing
 * from the core to its full reach over the 4s loop (×bloomCycles) and snapping
 * back at the wrap, so the still-frame (t=0) shows the seeds and mid-loop the
 * full bloom.
 */
// scheme-mode: indexed — alternating spikes take fgColors, tip lightened toward white
export const growingCrystalBloom: PatternGenerator = {
  name: 'growing-crystal-bloom',
  displayName: 'Growing Crystal Bloom',
  description: 'Radial crystal spikes nucleating from a central core, lengthening outward over the loop then resetting to seed slivers',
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
    const spikes = Math.round(getParam(options, paramDefs, 'spikes'));
    const bloomCycles = Math.round(getParam(options, paramDefs, 'bloomCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the maximum reach of the spikes (denser/sparser bloom).
    const reach = Math.hypot(width, height) * 0.6 * granularity;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, bloomCycles);
    // Sawtooth grow factor in [0,1): seamless because it wraps at the loop end.
    const grow = (phase / (Math.PI * 2)) % 1;
    const len = reach * (0.12 + 0.88 * grow);

    const cx = width / 2;
    const cy = height / 2;

    for (let i = 0; i < spikes; i++) {
      const a = (i / spikes) * Math.PI * 2;
      const halfW = (Math.PI / spikes) * 0.55;
      const tipX = cx + Math.cos(a) * len;
      const tipY = cy + Math.sin(a) * len;
      const baseL = cx + Math.cos(a - halfW) * (len * 0.18);
      const baseLy = cy + Math.sin(a - halfW) * (len * 0.18);
      const baseR = cx + Math.cos(a + halfW) * (len * 0.18);
      const baseRy = cy + Math.sin(a + halfW) * (len * 0.18);
      const col = palette[i % palette.length];
      ctx.fillStyle = lerpColor(col, '#ffffff', 0.25 + 0.4 * grow);
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(baseL, baseLy);
      ctx.lineTo(baseR, baseRy);
      ctx.closePath();
      ctx.fill();
    }
  },
};
