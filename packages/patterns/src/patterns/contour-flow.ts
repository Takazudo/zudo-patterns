import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'levels',
    label: 'Contour Levels',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'ridgeFreq',
    label: 'Ridge Frequency',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Terrain Scale' }),
];

/**
 * contour-flow — a topographic elevation field whose contour lines flow across
 * the canvas as the underlying scalar height field is phase-advanced in time.
 *
 * Motion: the height field's two sinusoids are offset by `phase`, an integer
 * number of full 2π cycles over the 4s loop, so the banded iso-contours appear
 * to migrate continuously and frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — successive elevation bands step through fgColors low→high
export const contourFlow: PatternGenerator = {
  name: 'contour-flow',
  displayName: 'Contour Flow',
  description: 'Topographic contour bands that migrate across a rolling elevation field as its height surface is advanced in time',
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
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const ridgeFreq = Math.round(getParam(options, paramDefs, 'ridgeFreq'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Resolution of the sampled field; granularity scales the terrain feature size.
    const step = Math.max(2, Math.round(4 / granularity));
    const fx = (ridgeFreq * 2 * Math.PI) / width;
    const fy = (ridgeFreq * 2 * Math.PI) / height;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Height field: two travelling wave trains drifting in opposite phase.
        const h =
          Math.sin(x * fx + phase) +
          Math.sin(y * fy - phase * 0.5) +
          Math.sin((x + y) * fx * 0.5 + phase * 1.5);
        const norm = (h + 3) / 6;
        const band = Math.min(levels - 1, Math.floor(norm * levels));
        const frac = norm * levels - band;
        const c0 = palette[band % palette.length];
        const c1 = palette[(band + 1) % palette.length];
        ctx.fillStyle = lerpColor(c0, c1, frac);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
