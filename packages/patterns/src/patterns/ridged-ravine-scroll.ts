import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, lerpColor, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'octaves',
    label: 'Ridge Detail',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'sharpness',
    label: 'Ridge Sharpness',
    min: 1,
    max: 4,
    step: 0.1,
    defaultValue: 2.2,
  },
  {
    type: 'slider',
    key: 'scrollCycles',
    label: 'Scroll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * ridged-ravine-scroll — ridged fractal noise (absolute-value fBm folded into
 * sharp crests) shaded into a carved ravine relief that scrolls sideways, like
 * an endlessly migrating canyon-floor texture.
 *
 * Motion is two seamless components, both phase-driven off the 4s loop:
 *   1. A wrapping horizontal scroll: the noise X input advances by an integer
 *      number of full noise-periods over the loop, so the texture re-registers
 *      exactly at t=4s.
 *   2. A vertical warp whose offset orbits a circle in noise-space (sin/cos of
 *      phase) so the ravine "breathes" as it scrolls — also period-exact.
 * t=0 ≡ t=4s (seamless); t=0 is the still keyframe.
 */
// scheme-mode: blended — ravine depth lerps a crest tone toward its darkened floor
export const ridgedRavineScroll: PatternGenerator = {
  name: 'ridged-ravine-scroll',
  displayName: 'Ridged Ravine Scroll',
  description: 'Sharp ridged fractal-noise crests shaded into a carved canyon relief that scrolls endlessly sideways while the ravine floor breathes, blending each crest tone toward its shadowed depth',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs. Per-pixel ridged fBm — medium tier.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'medium',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const octaves = Math.round(getParam(options, paramDefs, 'octaves'));
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the spatial frequency of the ridge field: higher
    // granularity = tighter, more fractured ravines; lower = broad smooth gorges.
    const freq = 0.016 * granularity;
    // rand is STRUCTURAL ONLY — seeds the noise permutation table.
    const noise = createNoise2D(options.rand);

    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    // Horizontal scroll: advance the noise X input by a whole multiple of 2π in
    // PHASE terms. Converting phase→noise-space units gives a period-exact wrap.
    const scrollX = (phase / (2 * Math.PI)) * 6;
    // Vertical warp orbits a circle so the breathe loops seamlessly.
    const warpRadius = 1.2;
    const wy = warpRadius * Math.sin(phase);

    const crest = fgColors.length > 0 ? fgColors[0] : bg;
    const floor = darken(crest, 0.55);
    // A second fg tints the shallow shelves between crest and floor.
    const shelf = fgColors.length > 1 ? fgColors[1] : crest;

    // Step size derived from granularity; +4 over-scan keeps the field full-bleed.
    const step = Math.max(1, Math.round(3 / Math.max(0.5, granularity)));
    const overscan = step * 4;

    for (let py = -overscan; py < height + overscan; py += step) {
      for (let px = -overscan; px < width + overscan; px += step) {
        const nx = (px * freq) + scrollX;
        const ny = (py * freq) + wy;
        // Ridged noise: 1 - |fbm| folds the field into sharp crest lines.
        const raw = fbm(noise, nx, ny, octaves);
        let ridge = 1 - Math.abs(raw);
        // Sharpen the crests; clamp into [0,1] as carved ravine depth.
        ridge = Math.pow(Math.max(0, Math.min(1, ridge)), sharpness);
        // Shade: deep crests = crest tone, mid = shelf, troughs = floor.
        const mid = lerpColor(floor, shelf, ridge);
        ctx.fillStyle = lerpColor(mid, crest, ridge * ridge);
        ctx.fillRect(px, py, step, step);
      }
    }
  },
};
