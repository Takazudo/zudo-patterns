import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depthBands',
    label: 'Depth Bands',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'tideCycles',
    label: 'Tide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam({ label: 'Basin Scale' }),
];

/**
 * bathymetric-tide — nested bathymetric depth tints whose isobath thresholds
 * rise and fall together like a tide, so the colored depth shelves visibly
 * advance toward and retreat from the shoreline over the loop.
 *
 * Motion: a `sin(phase)` tide offset shifts every depth threshold uniformly;
 * `tideCycles` whole cycles over 4s keep frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — depth shelves step shallow→deep through fgColors
export const bathymetricTide: PatternGenerator = {
  name: 'bathymetric-tide',
  displayName: 'Bathymetric Tide',
  description: 'Concentric ocean-depth tints whose isobath shelves swell and recede like a rising and falling tide around a basin',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const depthBands = Math.round(getParam(options, paramDefs, 'depthBands'));
    const tideCycles = Math.round(getParam(options, paramDefs, 'tideCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, tideCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const step = Math.max(2, Math.round(4 / granularity));
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy);

    // Tide offset advances the isobath thresholds continuously so the shelves
    // sweep inward across the whole loop (linear in phase → distinct at every
    // fraction of the loop, and seamless because depth is taken modulo 1).
    const tide = phase / (2 * Math.PI);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const dx = x - cx;
        const dy = y - cy;
        // Elliptical basin: radial depth deepening toward the center.
        const r = Math.hypot(dx, dy * 1.15) / maxR;
        const depth = (1 - r + tide) % 1;
        const u = ((depth % 1) + 1) % 1;
        const band = Math.min(depthBands - 1, Math.floor(u * depthBands));
        const frac = u * depthBands - band;
        const c0 = palette[band % palette.length];
        const c1 = palette[(band + 1) % palette.length];
        ctx.fillStyle = lerpColor(c0, c1, frac);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
