import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'levels',
    label: 'Contour Levels',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Crispness',
    min: 0.03,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam({ label: 'Terrain Scale' }),
];

/**
 * contour-drift — isolines of an fbm elevation field, where only the thin bands
 * sitting on each integer contour level are inked, leaving a topographic map of
 * drifting contour lines over the background.
 *
 * Motion: the noise field is sampled at a slowly translating offset
 * `(phase, -phase*0.6)`; the whole loop translates the terrain by an integer
 * number of full noise periods so frame 0 ≡ frame 4s (seamless drift).
 */
// scheme-mode: indexed — each contour band picks its ink color by elevation level
export const contourDrift: PatternGenerator = {
  name: 'contour-drift',
  displayName: 'Contour Drift',
  description: 'Thin topographic isolines traced over a noise terrain that slides sideways, so the contour rings appear to drift across the map',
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
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;

    // Translate the noise field by whole periods so the loop closes seamlessly.
    const phase = loopPhase(options.timeSec, 4, 1);
    const drift = (phase / (2 * Math.PI)) * 6;

    const baseScale = 0.01;
    const noiseScale = baseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;
    const step = Math.max(2, Math.round(4 / granularity));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const v =
          (fbm(
            noise,
            (x - cx + ox) * noiseScale + cx * baseScale + drift,
            (y - cy + oy) * noiseScale + cy * baseScale - drift * 0.6,
            4,
          ) +
            1) /
          2;
        const scaled = v * levels;
        const band = Math.floor(scaled);
        // Distance to the nearest integer contour line.
        const d = Math.abs(scaled - Math.round(scaled));
        if (d > lineWidth) continue;
        const intensity = 1 - d / lineWidth;
        ctx.fillStyle = withAlpha(palette[band % palette.length], intensity);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
