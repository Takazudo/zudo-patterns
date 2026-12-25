import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'levels',
    label: 'Nest Levels',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'shrink',
    label: 'Shrink Ratio',
    min: 0.55,
    max: 0.85,
    step: 0.01,
    defaultValue: 0.72,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * recursive-square-zoom-breathe — a tunnel of nested, rotated squares that
 * appears to be flown into and pulled back out of, a self-similar zoom that
 * never reaches an end because each square is replaced by its child.
 *
 * Motion: an exponential scale offset cycles 0→1→0 over the loop. As it crosses
 * 1.0 the whole stack advances by one nesting level, so the infinite-zoom seam
 * is invisible and t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each nesting ring takes the next fgColor
export const recursiveSquareZoomBreathe: PatternGenerator = {
  name: 'recursive-square-zoom-breathe',
  displayName: 'Recursive Square Zoom Breathe',
  description: 'A tunnel of nested rotated squares flown into and pulled back out of, a seamless self-similar zoom that never reaches an end',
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
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const shrink = getParam(options, paramDefs, 'shrink');
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, breathCycles);
    // Continuous zoom progress 0→1 per cycle; the stack scrolls by 1/shrink so
    // the seam where the outermost square leaves matches the new innermost one.
    const zoom = (phase / (2 * Math.PI)) % 1;
    const scaleStep = 1 / shrink;
    const zoomScale = Math.pow(scaleStep, zoom);

    const cx = width / 2;
    const cy = height / 2;
    // Granularity widens the starting square (≥1 dimension scaled).
    const base = Math.min(width, height) * 0.95 * granularity;

    ctx.save();
    ctx.translate(cx, cy);
    for (let i = -1; i < levels; i++) {
      const size = base * Math.pow(shrink, i) / zoomScale;
      if (size < 1) continue;
      const angle = i * 0.32;
      ctx.strokeStyle = palette[((i % palette.length) + palette.length) % palette.length];
      ctx.lineWidth = Math.max(0.5, size * 0.02);
      ctx.save();
      ctx.rotate(angle);
      ctx.strokeRect(-size / 2, -size / 2, size, size);
      ctx.restore();
    }
    ctx.restore();
  },
};
