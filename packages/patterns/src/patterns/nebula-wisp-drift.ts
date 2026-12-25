import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'octaves',
    label: 'Wisp Detail',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'density',
    label: 'Cloud Density',
    type: 'slider',
    min: 0.3,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.52,
  },
  colorOffsetParam(),
];

/**
 * nebula-wisp-drift — soft interstellar gas clouds built from fbm noise that
 * slowly migrate across the canvas. The noise sample point is advanced along a
 * circular path keyed to the loop phase, so the whole cloudbank drifts and
 * returns to its start at t=duration (seamless). Brighter fg colors mark the
 * denser cores of each wisp.
 */
// scheme-mode: semantic — bg space + wisps from fg pool
export const nebulaWispDrift: PatternGenerator = {
  name: 'nebula-wisp-drift',
  displayName: 'Nebula Wisp Drift',
  description: 'Soft fbm-noise interstellar gas clouds that slowly migrate across deep space, brightening at their dense cores',
  paramDefs,

  animatable: {
    defaultDurationMs: 8000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const octaves = Math.round(getParam(options, paramDefs, 'octaves'));
    const density = getParam(options, paramDefs, 'density');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const palette = fgColors.length > 0 ? fgColors : ['#888888'];

    const phase = loopPhase(options.timeSec, 8, 1);
    // Circular drift of the sample window — closes the loop.
    const driftX = Math.cos(phase) * 60;
    const driftY = Math.sin(phase) * 60;

    // density now seed-randomizes (pgen#3474) up to 0.8; combined with a low
    // seed-drawn granularity (very smooth, zoomed-out noise) a high threshold
    // suppressed every cell on smaller canvases → fully blank. Cap the effective
    // gate so the field's natural peaks always surface at least a few wisps.
    const effDensity = Math.min(density, 0.65);
    const baseScale = 0.006;
    const scale = baseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;
    const cell = Math.max(2, Math.round(4 / granularity));
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cell;
        const y = r * cell;
        const v =
          (fbm(
            noise,
            (x - cx + ox + driftX) * scale + cx * baseScale,
            (y - cy + oy + driftY) * scale + cy * baseScale,
            octaves,
          ) +
            1) /
          2;
        if (v < effDensity) continue;
        const intensity = (v - effDensity) / (1 - effDensity);
        const idx = Math.floor(intensity * (palette.length - 1) + colorOffset) % palette.length;
        const col = intensity > 0.75 ? lighten(palette[idx], 0.3) : palette[idx];
        ctx.fillStyle = withAlpha(col, 0.25 + intensity * 0.6);
        ctx.fillRect(x, y, cell, cell);
      }
    }
  },
};
