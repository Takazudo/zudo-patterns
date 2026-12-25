import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sparkle',
    label: 'Sparkle Density',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * grid-shimmer — a dense lattice of small square cells that twinkle: each cell
 * fades its fill in and out on its own fixed phase offset (derived structurally
 * from its position, not from rand-for-motion), so the surface glints like
 * light on tile, with no two neighbours peaking together.
 *
 * Motion: cell alpha = (sin(phase + cellOffset)+1)/2; phase runs integer cycles
 * over 4s so every cell returns to its t=0 brightness at t=4s (seamless).
 */
// scheme-mode: indexed — each cell picks an fg color by a fixed positional index
export const gridShimmer: PatternGenerator = {
  name: 'grid-shimmer',
  displayName: 'Grid Shimmer',
  description: 'A dense field of tiny square tiles that twinkle out of phase with one another, each cell fading in and out on its own offset so the lattice glints like sun on a tiled wall',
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

    const { width, height } = options;
    const sparkle = Math.round(getParam(options, paramDefs, 'sparkle'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cell = Math.max(5, 14 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 3);
    const gap = Math.max(1, cell * 0.12);

    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        // Fixed positional offset (structural, not rand-for-motion).
        const offset = ((c * 7 + r * 13) % 17) / 17 * Math.PI * 2;
        const density = sparkle / 5;
        const a = (Math.sin(phase + offset) + 1) / 2;
        const alpha = Math.max(0, a - (1 - density)) / Math.max(0.01, density);
        if (alpha <= 0.01) continue;
        const color = palette[(c * 3 + r * 5 + palette.length * 4) % palette.length];
        ctx.fillStyle = withAlpha(color, 0.2 + 0.8 * alpha);
        ctx.fillRect(c * cell + ox + gap, r * cell + oy + gap, cell - gap * 2, cell - gap * 2);
      }
    }
  },
};
