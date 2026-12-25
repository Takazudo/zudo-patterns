import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor, withAlpha, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'grainAmount',
    label: 'Grain Amount',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'washTilt',
    label: 'Wash Tilt',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * film-grain-wash — a soft two-tone vertical wash overlaid with restless film
 * grain that shimmers and crawls, like a projected analog frame. The grain is
 * sampled from animated noise so it never freezes.
 *
 * Motion: the grain field is sampled on a circle in noise-space whose angle
 * completes one turn over the 4s loop, so the speckle returns to its t=0 layout
 * at t=4s (seamless).
 */
// scheme-mode: semantic — two-tone fg wash dusted with animated grain
export const filmGrainWash: PatternGenerator = {
  name: 'film-grain-wash',
  displayName: 'Film Grain Wash',
  description: 'A soft two-tone wash dusted with restless shimmering film grain like a projected analog frame',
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
    const grainAmount = getParam(options, paramDefs, 'grainAmount');
    const washTilt = getParam(options, paramDefs, 'washTilt');
    const granularity = getParam(options, paramDefs, 'granularity');

    const top = fgColors[0] ?? bg;
    const bottom = fgColors[1] ?? bg;
    const noise = createNoise2D(rand);
    const phase = loopPhase(options.timeSec, 4, 1);
    const cosP = Math.cos(phase);
    const sinP = Math.sin(phase);

    // Base two-tone vertical wash, tilted slightly toward the bottom color.
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, top);
    grad.addColorStop(1, lerpColor(top, bottom, 0.4 + 0.6 * washTilt));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Granularity controls grain cell size: higher granularity = finer speckle.
    const cell = Math.max(1, Math.round(2 / granularity));
    const noiseScale = 0.4;
    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        // Looped noise sample: speckle crawls and shimmers, then returns.
        const n = noise(x * noiseScale + cosP * 8, y * noiseScale + sinP * 8);
        const v = (n + 1) / 2;
        if (v < 0.5) continue;
        const a = (v - 0.5) * 2 * grainAmount;
        // Bright specks lean white, dark specks lean black — classic grain.
        const speck = n > 0 ? '#ffffff' : '#000000';
        ctx.fillStyle = withAlpha(speck, a);
        ctx.fillRect(x, y, cell, cell);
      }
    }
  },
};
