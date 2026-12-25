import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // How dark the corners get, 0 = no vignette, 1 = fully dark edges.
  { type: 'slider', key: 'strength', label: 'Strength', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  // Where the falloff starts as a fraction of the radius — higher = larger clear center.
  { type: 'slider', key: 'innerStop', label: 'Clear Center Size', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.45 },
  // Granularity controls how many concentric falloff rings the soft edge is sampled into.
  granularityParam({ label: 'Falloff Resolution' }),
];

/**
 * Vignette — a flat color base with a soft radial darkening toward the edges,
 * leaving a clear bright center. The classic photographic edge-falloff used as a
 * calm backdrop that draws the eye inward toward centered text or UI.
 */
// scheme-mode: minimal-2 — flat bg base darkened toward the edges, one fg tint
export const vignette: PatternGenerator = {
  name: 'vignette',
  displayName: 'Vignette',
  description: 'Flat base with a soft radial edge darkening that frames a clear bright center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const strength = getParam(options, paramDefs, 'strength');
    const innerStop = getParam(options, paramDefs, 'innerStop');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Slight tint: nudge the flat base toward a seeded fg color for warmth/coolness.
    const tintIdx = Math.floor(rand() * fgColors.length);
    const tint = fgColors[tintIdx % fgColors.length];
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = withAlpha(tint, 0.06);
    ctx.fillRect(0, 0, width, height);

    const cx = width / 2;
    const cy = height / 2;
    const maxRadius = Math.sqrt(width * width + height * height) / 2;

    // The edge color: a darkened version of the base for a natural shadow falloff.
    const edge = darken(bg, 0.25);

    // Granularity scales the number of falloff rings — higher = smoother edge.
    const rings = Math.max(12, Math.round(48 * granularity));

    // The clear center spans r < innerR; the shadow lives only in the annular
    // falloff region [innerR, maxRadius]. Draw NON-OVERLAPPING annular bands
    // (outer arc + reversed inner arc punches a hole) so the centre is never
    // painted — each band gets the absolute target darkness for its radius,
    // ramping 0 at the inner stop up to `strength` at the corners. Filling discs
    // here would darken the centre most (every disc covers it); annuli fix that.
    const innerR = maxRadius * innerStop;
    const span = maxRadius - innerR;
    for (let i = 0; i < rings; i++) {
      const rLo = innerR + (span * i) / rings;
      const rHi = innerR + (span * (i + 1)) / rings;
      const midFrac = (i + 0.5) / rings; // 0 near clear centre → 1 at the edge
      const alpha = strength * Math.pow(midFrac, 1.6);
      ctx.fillStyle = withAlpha(edge, Math.min(1, alpha));
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0, rHi), 0, Math.PI * 2, false);
      ctx.arc(cx, cy, Math.max(0, rLo), 0, Math.PI * 2, true);
      ctx.fill();
    }
  },
};
