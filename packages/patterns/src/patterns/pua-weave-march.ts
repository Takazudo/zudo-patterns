import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Warp Columns',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * pua-weave-march — the angular hooked-rhombus ikat figures of Iban *pua kumbu*
 * ritual cloth (Borneo), rendered as a woven grid whose interlocking warp/weft
 * blocks march sideways as if the loom is advancing, picks shimmering by row.
 *
 * Motion: the block coloring scrolls horizontally by `phase` and a per-pick
 * shimmer `sin(col − phase)` runs the weave; both seamless over the 4s loop.
 */
// scheme-mode: indexed — weft blocks from fgColors, lit pick toward an accent
export const puaWeaveMarch: PatternGenerator = {
  name: 'pua-weave-march',
  displayName: 'Pua Weave March',
  description: 'Angular Iban pua-kumbu ikat figures woven into an interlocking grid that marches sideways as the loom advances, picks shimmering row by row',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const effCols = Math.max(4, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 1;
    const phase = loopPhase(options.timeSec, 4, 1);
    // Scroll one cell per loop so the march is seamless.
    const shift = (phase / (Math.PI * 2)) * cell;

    for (let r = 0; r < rows; r++) {
      for (let c = -1; c < effCols + 1; c++) {
        const x = c * cell + shift;
        const y = r * cell;
        // Color index scrolls with the march.
        const idx = ((c - r + Math.floor(phase / (Math.PI * 2))) % palette.length + palette.length) % palette.length;
        const block = palette[idx];
        const accent = palette[(idx + 1) % palette.length];
        // Per-pick shimmer runs along columns.
        const lit = 0.5 + 0.5 * Math.sin(c * 0.7 - phase * 2 + r * 0.5);

        // Checker the warp/weft so neighbours interlock.
        const dark = (r + c) % 2 === 0;
        const base = dark ? lerpColor(block, bg, 0.15) : lerpColor(block, bg, 0.45);
        ctx.fillStyle = lerpColor(base, accent, lit * 0.4);
        ctx.fillRect(x, y, cell + 1, cell + 1);

        // Hooked-rhombus accent — the pua figure.
        ctx.strokeStyle = lerpColor(accent, bg, 0.2);
        ctx.lineWidth = Math.max(1, cell * 0.1);
        ctx.beginPath();
        ctx.moveTo(x + cell * 0.5, y + cell * 0.12);
        ctx.lineTo(x + cell * 0.88, y + cell * 0.5);
        ctx.lineTo(x + cell * 0.5, y + cell * 0.88);
        ctx.lineTo(x + cell * 0.12, y + cell * 0.5);
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
