import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Wave Bands',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Warp Amplitude',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * kinetic-op-waves — Bridget-Riley-style op-art: a field of parallel horizontal
 * stripes whose edges ripple with a travelling sine wave, producing the
 * shimmering optical-illusion motion characteristic of kinetic op art.
 *
 * Motion: the sine carrier travels through one full cycle over the 4s loop
 * (loopPhase, cycles=1), so t=0 and t=4s share the same crest positions —
 * seamless. Every stripe edge is offset horizontally by the wave.
 */
// scheme-mode: indexed — alternating stripes cycle through fgColors over bg
export const kineticOpWaves: PatternGenerator = {
  name: 'kinetic-op-waves',
  displayName: 'Kinetic Op Waves',
  description: 'Parallel op-art stripes whose edges ripple with a travelling sine wave, shimmering with kinetic optical-illusion motion',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const bandH = height / bands;
    // Granularity scales the number of horizontal sample columns: finer = smoother ripple.
    const cols = Math.max(16, Math.floor(48 * granularity));
    const stepX = width / cols;

    for (let b = -2; b < bands + 4; b++) {
      ctx.fillStyle = palette[((b % palette.length) + palette.length) % palette.length];
      const baseY = b * bandH;
      ctx.beginPath();
      ctx.moveTo(0, baseY);
      for (let c = 0; c <= cols; c++) {
        const x = c * stepX;
        const wobble = Math.sin((x / width) * Math.PI * 4 + phase + b * 0.5) * amplitude;
        ctx.lineTo(x, baseY + wobble);
      }
      for (let c = cols; c >= 0; c--) {
        const x = c * stepX;
        const wobble = Math.sin((x / width) * Math.PI * 4 + phase + (b + 1) * 0.5) * amplitude;
        ctx.lineTo(x, baseY + bandH + wobble);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
