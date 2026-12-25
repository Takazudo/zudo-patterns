import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ridges',
    label: 'Ridge Count',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'reliefDepth',
    label: 'Relief Depth',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Terrain Scale' }),
];

/**
 * hillshade-sweep — a shaded-relief terrain whose illumination is recomputed
 * each frame as the sun's azimuth sweeps a full circle around the horizon, so
 * ridges that are lit on one side fall into shadow as the light arcs over.
 *
 * Motion: the light direction is `(cos phase, sin phase)`; one whole 2π sweep
 * over the 4s loop keeps frame 0 ≡ frame 4s (seamless sunrise-to-sunrise).
 */
// scheme-mode: indexed — shaded relief ramps dark→light across fgColors
export const hillshadeSweep: PatternGenerator = {
  name: 'hillshade-sweep',
  displayName: 'Hillshade Sweep',
  description: 'Shaded-relief mountains whose lit and shadowed slopes flip as the sun azimuth sweeps a full circle around the terrain',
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
    const ridges = Math.round(getParam(options, paramDefs, 'ridges'));
    const reliefDepth = Math.round(getParam(options, paramDefs, 'reliefDepth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const step = Math.max(2, Math.round(4 / granularity));
    const fx = (ridges * 2 * Math.PI) / width;
    const fy = (ridges * 2 * Math.PI) / height;

    // Sun direction sweeping the horizon.
    const lx = Math.cos(phase);
    const ly = Math.sin(phase);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Surface gradient of a static terrain height field.
        const gx = reliefDepth * fx * Math.cos(x * fx) * Math.sin(y * fy * 0.7 + 1);
        const gy = reliefDepth * fy * Math.cos(y * fy) * Math.sin(x * fx * 0.7 + 1);
        // Lambertian-style shade: how aligned the slope is with the light.
        const shade = 0.5 + 0.5 * Math.tanh(gx * lx + gy * ly);
        const u = Math.min(0.999, Math.max(0, shade));
        const band = Math.floor(u * (palette.length));
        const frac = u * palette.length - band;
        const c0 = palette[band % palette.length];
        const c1 = palette[(band + 1) % palette.length];
        ctx.fillStyle = lerpColor(c0, c1, frac);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
