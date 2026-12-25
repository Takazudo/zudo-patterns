import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'points',
    label: 'Star Points',
    min: 8,
    max: 16,
    step: 2,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * timurid-star-rotate — the great many-pointed star of Timurid dome tilework
 * (Samarkand / Herat), tiled with its interstitial kite shapes. The central
 * stars rotate slowly while their points brighten in a chasing ring of light.
 *
 * Motion: star rotation = phase (single cycle) plus a per-point chase
 * `cos(phase·2 − point)`, so the lattice returns to start at t=4s (seamless).
 */
// scheme-mode: indexed — star ink from fgColors, point chase lerped to accent
export const timuridStarRotate: PatternGenerator = {
  name: 'timurid-star-rotate',
  displayName: 'Timurid Star Rotate',
  description: 'The many-pointed star of Timurid dome tilework tiled with its interstitial kites, the stars rotating slowly as a chasing ring of light runs around their points',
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
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(2, Math.round(3 * granularity));
    const cellW = width / cols;
    const rows = Math.max(2, Math.round(height / cellW));
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const outer = Math.min(cellW, cellH) * 0.48;
        const inner = outer * 0.5;
        const sign = (r + c) % 2 === 0 ? 1 : -1;
        const rot = sign * phase * 0.5;
        const ink = palette[(r + c) % palette.length];
        const accent = palette[(r + c + 1) % palette.length];

        // Many-pointed star polygon.
        ctx.beginPath();
        for (let k = 0; k < points * 2; k++) {
          const rr = k % 2 === 0 ? outer : inner;
          const a = rot + (k / (points * 2)) * Math.PI * 2;
          const px = cx + Math.cos(a) * rr;
          const py = cy + Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = lerpColor(ink, bg, 0.2);
        ctx.fill();

        // Chasing point highlights.
        ctx.lineCap = 'round';
        for (let k = 0; k < points; k++) {
          const a = rot + (k / points) * Math.PI * 2;
          const lit = 0.5 + 0.5 * Math.cos(phase * 2 - k * 0.8);
          ctx.strokeStyle = lerpColor(ink, accent, lit);
          ctx.lineWidth = Math.max(1, outer * (0.05 + 0.05 * lit));
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * inner * 0.5, cy + Math.sin(a) * inner * 0.5);
          ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
          ctx.stroke();
        }
        ctx.fillStyle = lerpColor(accent, palette[(r + c + 2) % palette.length], 0.5);
        ctx.beginPath();
        ctx.arc(cx, cy, inner * 0.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
