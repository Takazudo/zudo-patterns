import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiles',
    label: 'Ogee Columns',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * ogee-shimmer — a classic ogee (onion / S-curve) lattice in which a diagonal
 * band of brightness sweeps across the tiles, so each ogee briefly catches the
 * light and dims again, like glazed tilework under a moving highlight.
 *
 * Motion: the shimmer is a travelling cosine highlight keyed to tile (col+row)
 * and `phase` (integer cycles over 4s) — the geometry is fixed, only the
 * lighten amount animates. rand only assigns each tile its base colour.
 */
// scheme-mode: indexed — ogee tiles cycle through fgColors, shimmer lightens
export const ogeeShimmer: PatternGenerator = {
  name: 'ogee-shimmer',
  displayName: 'Ogee Shimmer',
  description: 'A classic ogee S-curve lattice where a diagonal highlight sweeps across the tiles so each onion shape catches and loses the light like glazed tilework',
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
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (smaller) ogee tiles across the width.
    const cols = Math.max(2, Math.round(tiles * granularity));
    const tileW = width / cols;
    const tileH = tileW * 1.3;
    const rows = Math.ceil(height / tileH) + 4;

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const drawOgee = (ox: number, oy: number, w: number, h: number) => {
      // Onion / ogee outline built from four cubic beziers around the cell.
      const cx = ox + w / 2;
      ctx.beginPath();
      ctx.moveTo(cx, oy);
      ctx.bezierCurveTo(ox + w, oy + h * 0.1, ox + w, oy + h * 0.55, cx, oy + h);
      ctx.bezierCurveTo(ox, oy + h * 0.55, ox, oy + h * 0.1, cx, oy);
      ctx.closePath();
      ctx.fill();
    };

    for (let r = -1; r < rows; r++) {
      for (let c = -1; c <= cols; c++) {
        const offsetX = r % 2 === 0 ? 0 : tileW / 2;
        const ox = c * tileW + offsetX;
        const oy = r * tileH;
        const base = palette[(r + c + cols * 4) % palette.length];
        // Travelling diagonal highlight: 0 = dim, 1 = lit.
        const lit = 0.5 + 0.5 * Math.cos((c + r) * 0.9 - phase);
        ctx.fillStyle = lerpColor(base, '#ffffff', lit * 0.35);
        drawOgee(ox, oy, tileW, tileH);
      }
    }
  },
};
