import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Rune Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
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
 * rune-shimmer-bands — vertical bands of angular runic glyphs (Elder-Futhark
 * style straight strokes and branches) swept by a traveling shimmer of light
 * that moves up the carved stones.
 *
 * Motion: a vertical highlight position advances each frame, brightening the
 * runes it passes over so light appears to ripple up the stelae. Integer
 * shimmerCycles over 4s make the sweep loop seamlessly.
 */
// scheme-mode: indexed — carved strokes use one fgColor, shimmer uses another
export const runeShimmerBands: PatternGenerator = {
  name: 'rune-shimmer-bands',
  displayName: 'Rune Shimmer Bands',
  description: 'Vertical bands of angular Futhark-style runic glyphs swept by a traveling band of light that ripples up the carved stones',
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
    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const colW = width / Math.max(1, columns * granularity);
    const carve = fgColors[0] ?? bg;
    const shimmer = fgColors[1 % fgColors.length] ?? carve;

    const rowH = colW * 1.4;
    const cols = Math.ceil(width / colW) + 4;
    const rows = Math.ceil(height / rowH) + 4;
    // Shimmer highlight rises up the glyph stack and wraps once per cycle — a
    // sawtooth, so t=0 ≡ t=4s (seamless) while t=2 lands mid-sweep (animates).
    const sweepSpan = height + rowH * 4;
    const u = ((phase / (Math.PI * 2)) % 1 + 1) % 1;
    const shimmerY = sweepSpan - u * sweepSpan - rowH * 2;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        const x = c * colW + colW / 2;
        const y = r * rowH + rowH / 2;
        const dist = Math.abs(y - shimmerY);
        const glow = Math.max(0, 1 - dist / (rowH * 1.2));
        // lerpColor needs plain hex inputs; apply alpha to the blended result.
        ctx.strokeStyle = withAlpha(lerpColor(carve, shimmer, glow), 0.85 + glow * 0.15);
        ctx.lineWidth = Math.max(1, colW * (0.1 + glow * 0.05));
        const h = rowH * 0.6;
        const w = colW * 0.34;
        // Central stave plus angular branches — a stylised generic rune.
        ctx.beginPath();
        ctx.moveTo(x, y - h / 2);
        ctx.lineTo(x, y + h / 2);
        // Branch direction alternates per cell (structural, fixed by r+c).
        const dir = (r + c) % 2 === 0 ? 1 : -1;
        ctx.moveTo(x, y - h * 0.2);
        ctx.lineTo(x + w * dir, y - h * 0.4);
        ctx.moveTo(x, y + h * 0.05);
        ctx.lineTo(x + w * dir, y - h * 0.1);
        ctx.moveTo(x, y + h * 0.3);
        ctx.lineTo(x - w * dir, y + h * 0.45);
        ctx.stroke();
      }
    }
  },
};
