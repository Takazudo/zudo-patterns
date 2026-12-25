import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cell',
    label: 'Region Size',
    min: 18,
    max: 64,
    step: 2,
    defaultValue: 34,
  },
  {
    type: 'slider',
    key: 'gap',
    label: 'Border Gap',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam({ label: 'Map Scale' }),
];

/**
 * choropleth-shimmer — a choropleth map: a grid of regions, each shaded by a
 * scalar "data value". Every region's value oscillates in time on its own phase,
 * so the map shimmers as cells brighten and dim through the data color ramp
 * like a live statistical surface.
 *
 * Motion: each cell's value is `0.5 + 0.5*sin(phase + cellPhase)`; `phase` runs
 * one whole 2π cycle over the 4s loop so every cell returns to its starting
 * value and frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — each region's value picks a tint along the fg color ramp
export const choroplethShimmer: PatternGenerator = {
  name: 'choropleth-shimmer',
  displayName: 'Choropleth Shimmer',
  description: 'A grid choropleth map whose regions shimmer through a data color ramp as each cell value rises and falls on its own phase',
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
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const baseCell = getParam(options, paramDefs, 'cell');
    const gap = Math.round(getParam(options, paramDefs, 'gap'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Need at least 2 ramp stops to lerp between; pad with bg for 2-color schemes.
    const palette = fgColors.length >= 2 ? fgColors : [bg, fgColors[0] ?? bg];
    const cell = Math.max(6, Math.round(baseCell / granularity));
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Per-cell random phase offset, sampled deterministically by grid position.
    const cellPhase = (cx: number, cy: number): number => {
      const s = Math.sin(cx * 12.9898 + cy * 78.233) * 43758.5453;
      return (s - Math.floor(s)) * Math.PI * 2;
    };

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let cy = -2; cy * cell + oy < height; cy++) {
      for (let cx = -2; cx * cell + ox < width; cx++) {
        const px = cx * cell + ox;
        const py = cy * cell + oy;
        if (px + cell <= 0 || py + cell <= 0) continue;
        // Data value: a smooth oscillation on this cell's own phase.
        const v = 0.5 + 0.5 * Math.sin(phase + cellPhase(cx, cy));
        const scaled = v * (palette.length - 1);
        const band = Math.min(palette.length - 2, Math.floor(scaled));
        const frac = scaled - band;
        ctx.fillStyle = lerpColor(palette[band], palette[band + 1], frac);
        ctx.fillRect(px, py, cell - gap, cell - gap);
      }
    }
  },
};
