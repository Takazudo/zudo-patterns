import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arcs',
    label: 'Concentric Arcs',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * same-komon-shimmer — "sharkskin" komon, the finely-dotted fan of concentric
 * arc rows that samurai kamishimo were dyed with. Tiny dots fill nested arcs;
 * a light band sweeps across so the dots shimmer like sharkskin in the light.
 *
 * Motion: a diagonal brightness wave `sin(phase − dist)` over the arc rows,
 * single-cycle phase, frame at t=0 equals t=4s.
 */
// scheme-mode: indexed — dots from fgColors, brightened toward an accent by the shimmer
export const sameKomonShimmer: PatternGenerator = {
  name: 'same-komon-shimmer',
  displayName: 'Same Komon Shimmer',
  description: 'Sharkskin same-komon dotting — nested fans of fine dotted arcs across which a band of light sweeps so the rows shimmer',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const arcs = Math.round(getParam(options, paramDefs, 'arcs'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Fan tiles laid in a grid; granularity controls tile density.
    const tile = Math.max(14, (Math.min(width, height) / 2.4) / granularity);
    const cols = Math.ceil(width / tile) + 1;
    const rows = Math.ceil(height / tile) + 1;

    const phase = loopPhase(options.timeSec, 4, 1);
    const accent = palette[0];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Origin of each sharkskin fan, at the bottom of its tile.
        const ox = c * tile;
        const oy = (r + 1) * tile;
        for (let a = 1; a <= arcs; a++) {
          const radius = (a / arcs) * tile;
          const dotR = Math.max(0.6, tile * 0.035);
          const ink = palette[(r + c + a) % palette.length];
          // Light band travels diagonally over the fan rows.
          const lit = 0.5 + 0.5 * Math.sin(phase - (a + r + c) * 0.8);
          ctx.fillStyle = lerpColor(lerpColor(ink, bg, 0.25), accent, lit * 0.55);
          const count = a * 3 + 3;
          for (let d = 0; d <= count; d++) {
            const ang = Math.PI + (d / count) * Math.PI;
            const px = ox + Math.cos(ang) * radius;
            const py = oy + Math.sin(ang) * radius;
            ctx.beginPath();
            ctx.arc(px, py, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
