import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbons',
    label: 'Ribbon Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * ribbon-undulate — a stack of interwoven Celtic plait ribbons that undulate
 * with a traveling sine wave, the two-strand braid swelling and crossing as the
 * wave passes so the plaited cords appear to writhe.
 *
 * Motion: a sine wave's phase travels along the horizontal axis, displacing each
 * ribbon's vertical position; adjacent ribbons are offset so the braid weaves.
 * Integer waveCycles over 4s keep the undulation loop-seamless.
 */
// scheme-mode: indexed — each ribbon strand pulls its own color from fgColors
export const ribbonUndulate: PatternGenerator = {
  name: 'ribbon-undulate',
  displayName: 'Ribbon Undulate',
  description: 'Interwoven Celtic plait ribbons that undulate with a traveling sine wave, the braided cords swelling and crossing as the wave passes',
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
    const ribbons = Math.round(getParam(options, paramDefs, 'ribbons'));
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const lane = height / Math.max(1, ribbons * granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const laneCount = Math.ceil(height / lane) + 4;
    const samples = Math.max(40, Math.floor(width / 4));
    const amp = lane * 0.45;
    const spatialFreq = (Math.PI * 2 * 2) / width;

    ctx.lineCap = 'round';
    for (let l = -2; l < laneCount; l++) {
      const baseY = l * lane + lane / 2;
      // Two braided strands per lane, offset half a wavelength so they cross.
      for (let strand = 0; strand < 2; strand++) {
        const sOff = strand === 0 ? 0 : Math.PI;
        ctx.strokeStyle = withAlpha(palette[wrapIndex(l * 2 + strand, palette.length)], 0.9);
        ctx.lineWidth = Math.max(1.5, lane * 0.18);
        ctx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const x = (i / samples) * width;
          const y = baseY + Math.sin(x * spatialFreq + phase + l * 0.6 + sOff) * amp;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
