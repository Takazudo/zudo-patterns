import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedCount',
    label: 'Cell Count',
    min: 10,
    max: 30,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Edge Width',
    min: 1,
    max: 5,
    step: 0.5,
    defaultValue: 2.5,
  },
  granularityParam(),
];

/**
 * voronoi-shimmer — a dark Voronoi mosaic whose cell EDGES catch a band of
 * light that sweeps across the field, so the cracks between cells shimmer in
 * sequence like light running along a web of veins. Cell interiors stay muted;
 * only the borders brighten as the band passes their position.
 *
 * Motion: a moving highlight band (sin of x+y minus phase) brightens edge
 * pixels near where the band sits. phase loops a whole number of cycles per 4s
 * (seamless). Seed geometry is fixed (rand only).
 */
// scheme-mode: indexed — cell interiors use fgColors; edges glow toward white
export const voronoiShimmer: PatternGenerator = {
  name: 'voronoi-shimmer',
  displayName: 'Voronoi Shimmer',
  description: 'A muted Voronoi mosaic whose cell borders catch a sweeping band of light, so the cracks between cells shimmer in sequence like illumination running along a web of veins',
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
    const { bg, fgColors } = setupPatternColors(options);

    const { width, height, rand } = options;
    const seedCount = Math.round(getParam(options, paramDefs, 'seedCount'));
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    type Seed = { x: number; y: number; color: [number, number, number] };
    const seeds: Seed[] = [];
    for (let i = 0; i < seedCount; i++) {
      seeds.push({
        x: rand() * width,
        y: rand() * height,
        color: hexToRgb(palette[i % palette.length]),
      });
    }

    // Granularity scales sampling coarseness: higher granularity = finer step.
    const step = Math.max(1, Math.round(2 / granularity));
    const minDim = Math.min(width, height);
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        let best = Infinity;
        let second = Infinity;
        let bi = 0;
        for (let s = 0; s < seeds.length; s++) {
          const dx = x - seeds[s].x;
          const dy = y - seeds[s].y;
          const d = dx * dx + dy * dy;
          if (d < best) {
            second = best;
            best = d;
            bi = s;
          } else if (d < second) {
            second = d;
          }
        }
        // Edge proximity: small gap between nearest and 2nd-nearest = on an edge.
        const edge = Math.sqrt(second) - Math.sqrt(best);
        const onEdge = edge < edgeWidth;
        let [r, g, b] = seeds[bi].color;
        if (onEdge) {
          // Sweeping highlight band: bright where the band crosses this pixel.
          const band = 0.5 + 0.5 * Math.sin((x + y) / minDim * Math.PI * 2 - phase);
          const glow = band * band;
          r = r + (255 - r) * glow;
          g = g + (255 - g) * glow;
          b = b + (255 - b) * glow;
        } else {
          // Darken interiors so the edges read as the shimmer surface.
          r *= 0.4;
          g *= 0.4;
          b *= 0.4;
        }
        for (let yy = y; yy < Math.min(y + step, height); yy++) {
          for (let xx = x; xx < Math.min(x + step, width); xx++) {
            const idx = (yy * width + xx) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};
