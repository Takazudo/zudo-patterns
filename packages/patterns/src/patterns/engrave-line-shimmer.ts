import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineSpacing',
    label: 'Engraving Pitch',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'waveLength',
    label: 'Shimmer Wavelength',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.25,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * engrave-line-shimmer — a bank of parallel engraving / banknote burin lines whose
 * stroke weight swells and thins along a travelling wave. The thick-stroke crest rolls
 * along the lines so the engraving "shimmers" the way intaglio plate lines catch light
 * as they're tilted.
 *
 * Motion: each line's local weight = base · tone where tone is a sine of the along-line
 * coordinate minus `phase`; phase completes integer cycles over 4s (seamless). A π/2
 * phase offset puts the crest mid-line at t=0, so still ≠ mid-loop.
 */
// scheme-mode: indexed — line ink blends between two fg tones by stroke weight
export const engraveLineShimmer: PatternGenerator = {
  name: 'engrave-line-shimmer',
  displayName: 'Engrave Line Shimmer',
  description: 'A bank of parallel engraving burin lines whose stroke weight swells and thins along a travelling wave, shimmering like tilted intaglio plate lines',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(3, getParam(options, paramDefs, 'lineSpacing') / granularity);
    const waveLength = getParam(options, paramDefs, 'waveLength');
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const inkThin = palette[0];
    const inkThick = palette[1 % palette.length];

    // π/2 offset puts the shimmer crest mid-canvas at t=0.
    const phase = loopPhase(options.timeSec, 4, shimmerCycles) + Math.PI / 2;
    const step = Math.max(2, spacing * 0.5);
    const rows = Math.ceil(height / spacing) + 1;
    const wave = Math.max(0.001, waveLength) * width;

    for (let r = 0; r < rows; r++) {
      const y = r * spacing + spacing / 2;
      // Walk the line in short segments, modulating weight by the travelling wave.
      for (let x = 0; x < width; x += step) {
        const tone = 0.5 + 0.5 * Math.sin((x / wave) * Math.PI * 2 - phase + r * 0.5);
        const w = Math.max(0.4, spacing * (0.15 + 0.65 * tone));
        ctx.fillStyle = lerpColor(inkThin, inkThick, tone);
        ctx.fillRect(x, y - w / 2, step + 1, w);
      }
    }
  },
};
