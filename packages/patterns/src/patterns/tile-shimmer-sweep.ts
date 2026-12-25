import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileSize',
    label: 'Tile Size',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 13,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * tile-shimmer-sweep — a square tile grid where a soft diagonal specular band
 * travels across the surface, brightening whichever tiles it currently overlaps,
 * like light raking across glossy ceramic tiles.
 *
 * Motion: a diagonal highlight position advances with loopPhase across the
 * (x+y) diagonal axis; a tile's lighten amount is a Gaussian of its distance to
 * the band center, so the gloss appears to sweep corner-to-corner each loop.
 */
// scheme-mode: indexed — each tile keeps its palette color, brightened by the sweep
export const tileShimmerSweep: PatternGenerator = {
  name: 'tile-shimmer-sweep',
  displayName: 'Tile Shimmer Sweep',
  description: 'A glossy ceramic tile grid where a soft diagonal highlight band rakes corner-to-corner, brightening each tile only as the gloss passes over it',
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
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const ts = Math.max(5, Math.round(tileSize / granularity));
    const gap = Math.max(1, Math.round(ts * 0.12));

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const sweep = phase / (2 * Math.PI); // 0..1 per cycle

    const cols = Math.ceil(width / ts) + 4;
    const rows = Math.ceil(height / ts) + 4;
    // Diagonal extent the band travels along (in diagonal-coordinate units).
    const diagSpan = cols + rows;
    const bandPos = sweep * diagSpan;
    const bandWidth = Math.max(2.5, diagSpan * 0.14);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const baseColor = palette[((r * 31 + c) % palette.length + palette.length) % palette.length];
        const diag = c + r; // 0..diagSpan-ish
        // Wrap distance so the band re-enters seamlessly at the loop boundary.
        let d = Math.abs(diag - bandPos);
        d = Math.min(d, Math.abs(diag - bandPos + diagSpan), Math.abs(diag - bandPos - diagSpan));
        const glow = Math.exp(-(d * d) / (2 * bandWidth * bandWidth));
        ctx.fillStyle = glow > 0.02 ? lighten(baseColor, glow * 0.65) : baseColor;
        ctx.fillRect(c * ts, r * ts, ts - gap, ts - gap);
      }
    }
  },
};
