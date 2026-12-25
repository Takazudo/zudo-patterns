import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiles',
    label: 'Diamond Tiles',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * berber-diamond-pulse — a grid of Berber diamond medallions, each drawn as a set
 * of nested concentric diamond outlines that pulse outward like ripples on a rug,
 * the rings expanding from each centre and fading as they reach the tile edge.
 *
 * Motion: each ring's normalised radius advances by `frac(phase + ring/rings)` so
 * the ring set sweeps outward over the 4s loop and wraps seamlessly; using a
 * scrolling fractional phase (not a sine) guarantees t=0 differs from any later
 * frame, and t=0 == t=4s (seamless).
 */
// scheme-mode: indexed — concentric diamond rings cycle through fgColors
export const berberDiamondPulse: PatternGenerator = {
  name: 'berber-diamond-pulse',
  displayName: 'Berber Diamond Pulse',
  description: 'A grid of Berber diamond medallions whose nested concentric outlines pulse outward like ripples on a woven rug, each ring expanding from the centre and fading at the tile edge',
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
    const tiles = Math.round(getParam(options, paramDefs, 'tiles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / tiles;
    // Granularity controls how many diamond rows run down the rug.
    const rows = Math.max(2, Math.floor((height / cellW) * granularity));
    const cellH = height / rows;
    const rings = 4;

    // Fractional scrolling phase in [0,1): scrolls outward, t=0 != t=2, t=0 == t=4.
    const phase = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < tiles; c++) {
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const maxRad = Math.min(cellW, cellH) * 0.5;
        for (let k = 0; k < rings; k++) {
          // Each ring's outward progress; wraps in [0,1).
          const t = (phase + k / rings) % 1;
          const rad = maxRad * t;
          if (rad < maxRad * 0.04) continue;
          // Fade out as the ring approaches the tile edge.
          const fade = 1 - t;
          ctx.strokeStyle = palette[(r + c + k) % palette.length];
          ctx.lineWidth = Math.max(1, maxRad * 0.12 * fade);
          ctx.beginPath();
          ctx.moveTo(cx, cy - rad);
          ctx.lineTo(cx + rad, cy);
          ctx.lineTo(cx, cy + rad);
          ctx.lineTo(cx - rad, cy);
          ctx.closePath();
          ctx.stroke();
        }
      }
    }
  },
};
