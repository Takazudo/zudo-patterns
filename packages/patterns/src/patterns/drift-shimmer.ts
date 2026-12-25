import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Tile Density',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'rampSteps',
    label: 'Shade Steps',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * drift-shimmer — a field of micro-tiles, each painted with an asymmetric
 * light→dark luminance ramp (the Fraser–Wilcox / peripheral-drift driver). The
 * ramp's phase sweeps continuously across the grid over the loop, so the
 * asymmetric edges shift and the whole surface appears to crawl and shimmer.
 *
 * Motion: a single travelling-wave phase advances one full cycle over 4s, so
 * the still-frame at t=0 matches t=4s — seamless drift.
 */
// scheme-mode: tonal — each tile ramps between a light and dark fg colour
export const driftShimmer: PatternGenerator = {
  name: 'drift-shimmer',
  displayName: 'Drift Shimmer',
  description: 'Micro-tiles with lopsided light-to-dark shading whose ramp phase sweeps across the grid, making the surface seem to crawl sideways in your peripheral vision',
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
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const rampSteps = Math.round(getParam(options, paramDefs, 'rampSteps'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // granularity scales tile count along both axes: finer granularity = more,
    // smaller tiles across the field.
    const cols = Math.max(2, Math.round(density * granularity));
    const rows = Math.max(2, Math.round(density * granularity * (height / width)));
    const tw = width / cols;
    const th = height / rows;

    // Structural-only: choose the light/dark endpoints of the ramp once.
    const lightIdx = Math.floor(rand() * palette.length);
    const dark = bg;
    const light = palette[lightIdx];

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        // Travelling-wave position drives where each tile sits on the ramp; the
        // diagonal coupling (gx+gy) makes the drift read as a sideways crawl.
        const wave = (gx + gy) / (cols + rows);
        const u = wave * Math.PI * 2 + phase;
        // Quantize into discrete shade steps for the hard-edged drift look.
        const lvlRaw = (Math.sin(u) * 0.5 + 0.5) * (rampSteps - 1);
        const lvl = Math.round(lvlRaw) / (rampSteps - 1);
        ctx.fillStyle = lerpColor(dark, light, lvl);
        ctx.fillRect(Math.floor(gx * tw), Math.floor(gy * th), Math.ceil(tw) + 1, Math.ceil(th) + 1);
      }
    }
  },
};
