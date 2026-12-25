import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'rippleCycles',
    label: 'Ripple Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * tessellation-ripple-rings — a snub-square-style tiling of squares and tilted
 * squares whose tiles are brightened and darkened by concentric ripple rings
 * emanating from two off-center sources, like raindrops on a tiled pool.
 *
 * Motion: each tile's lightness is a sum of two sine waves of (distance to each
 * source · ringDensity − loopPhase); the interference of the two ripple sets
 * produces a shifting moiré that loops seamlessly. Tile positions/colors are
 * fixed; only the per-tile shade animates — distinct from the single radial
 * pulse of cairo-pentagon-pulse (two interfering sources, light/dark not hue).
 */
// scheme-mode: indexed — tiles hold an fgColor, shaded by ripple interference
export const tessellationRippleRings: PatternGenerator = {
  name: 'tessellation-ripple-rings',
  displayName: 'Tessellation Ripple Rings',
  description: 'A snub-square tiling shaded by two sets of interfering ripple rings spreading from off-center sources, like raindrops dappling a tiled pool',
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
    const ringDensity = getParam(options, paramDefs, 'ringDensity');
    const rippleCycles = Math.round(getParam(options, paramDefs, 'rippleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the cell size.
    const cell = Math.max(10, Math.round(26 * granularity));
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const phase = loopPhase(options.timeSec, 4, rippleCycles);
    const s1x = width * 0.28;
    const s1y = height * 0.32;
    const s2x = width * 0.74;
    const s2y = height * 0.68;
    const norm = Math.hypot(width, height);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        const d1 = (Math.hypot(cx - s1x, cy - s1y) / norm) * ringDensity * Math.PI * 2;
        const d2 = (Math.hypot(cx - s2x, cy - s2y) / norm) * ringDensity * Math.PI * 2;
        const wave = (Math.sin(d1 - phase) + Math.sin(d2 - phase)) * 0.5; // -1..1
        const base = palette[(((col + row) % palette.length) + palette.length) % palette.length];
        ctx.fillStyle =
          wave >= 0 ? lighten(base, wave * 0.6) : darken(base, 1 + wave * 0.45);
        // Alternate upright squares and 45°-rotated squares (snub-square feel).
        if ((col + row) % 2 === 0) {
          ctx.fillRect(col * cell, row * cell, cell - 1, cell - 1);
        } else {
          ctx.beginPath();
          ctx.moveTo(cx, row * cell + 1);
          ctx.lineTo(col * cell + cell - 1, cy);
          ctx.lineTo(cx, row * cell + cell - 1);
          ctx.lineTo(col * cell + 1, cy);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
