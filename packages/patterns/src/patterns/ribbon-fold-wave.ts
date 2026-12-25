import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'ribbonCount',
    label: 'Ribbon Count',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'foldDepth',
    label: 'Fold Depth',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  colorOffsetParam(),
];

/**
 * Ribbon Fold Wave — horizontal ribbon bands that undulate as a traveling fold
 * runs along their length. Each ribbon is drawn as a strip of short vertical
 * slices whose vertical offset follows a sine wave; a per-slice shade (lighten
 * on the rising face, darken on the falling face) gives the fold a creased,
 * pleated-ribbon look that appears to ripple sideways.
 *
 * Motion: the fold phase advances a whole number of 2π cycles over the 4s loop,
 * so t=0 and t=duration coincide (seamless). A π/2 head-start at t=0 puts the
 * still frame mid-fold, so t=0 differs from a mid-loop frame at t=2.
 */
// scheme-mode: indexed — each ribbon band takes the next fgColor
export const ribbonFoldWave: PatternGenerator = {
  name: 'ribbon-fold-wave',
  displayName: 'Ribbon Fold Wave',
  description: 'Stacked horizontal ribbons that ripple and crease as a fold travels along their length, catching shaded highlights as they bend',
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
    const g = getParam(options, paramDefs, 'granularity');
    const ribbonCount = Math.round(getParam(options, paramDefs, 'ribbonCount'));
    const foldDepth = getParam(options, paramDefs, 'foldDepth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const ribbonH = height / ribbonCount;
    // Vertical sway amplitude of the fold, as a fraction of a ribbon's height.
    const amp = (ribbonH * 0.5) * foldDepth;
    // Slice width drives smoothness of the fold; finer with granularity.
    const sliceW = Math.max(2, Math.round(6 / g));
    const cols = Math.ceil(width / sliceW) + 1;

    // Phase advances a whole number of cycles over 4s → seamless loop.
    const t = options.timeSec ?? 0;
    // π/2 head-start so the still frame at t=0 is already mid-fold.
    const phase = (2 * Math.PI * t) / 4 + Math.PI / 2;
    // Spatial frequency of the traveling fold across the canvas width.
    const waveK = (Math.PI * 2 * 1.5) / width;

    for (let rb = 0; rb < ribbonCount; rb++) {
      const baseColor = palette[wrapIndex(rb + colorOffset, palette.length)];
      const yBase = rb * ribbonH;
      for (let c = 0; c < cols; c++) {
        const x = c * sliceW;
        const wavePos = x * waveK - phase;
        const offset = Math.sin(wavePos) * amp;
        // Slope of the fold → shade: rising edge lit, falling edge shadowed.
        const slope = Math.cos(wavePos);
        const shade =
          slope > 0
            ? lighten(baseColor, slope * 0.35)
            : darken(baseColor, -slope * 0.35);
        ctx.fillStyle = shade;
        // Overdraw each slice vertically by the amplitude so neighbouring
        // ribbons stay seamless as they sway.
        ctx.fillRect(x, yBase + offset - amp, sliceW, ribbonH + amp * 2);
      }
    }
  },
};
