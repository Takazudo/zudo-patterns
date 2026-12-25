import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'grid',
    label: 'Inlay Grid',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'points',
    label: 'Star Points',
    min: 5,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * cosmati-twinkle — a Cosmatesque field of small inlaid stars set in a tight
 * grid, each star pulsing in size and brightness with a per-tile phase offset
 * so a glittering wave of twinkles ripples diagonally across the mosaic. Every
 * star returns to its starting size at t=4s (seamless shimmer).
 */
// scheme-mode: indexed — each grid tile's star uses a positional fgColor
export const cosmatiTwinkle: PatternGenerator = {
  name: 'cosmati-twinkle',
  displayName: 'Cosmati Twinkle',
  description:
    'A Cosmatesque inlay of tiny stars in a tight grid, each pulsing in size and glow on a staggered phase so a diagonal wave of twinkles ripples across the mosaic.',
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
    const grid = Math.round(getParam(options, paramDefs, 'grid'));
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, twinkleCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.max(2, Math.round(grid * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        if (cx > width + cell || cy > height + cell) continue;
        // Diagonal positional offset drives the twinkle wave (structural, not rand).
        const tilePhase = (c + r) * 0.9;
        const pulse = 0.5 + 0.5 * Math.sin(phase + tilePhase);
        const color = palette[(c + r) % palette.length];
        const rOuter = (cell * 0.42) * (0.35 + 0.65 * pulse);
        const rInner = rOuter * 0.42;

        ctx.fillStyle = withAlpha(color, 0.3 + 0.7 * pulse);
        ctx.beginPath();
        for (let p = 0; p < points * 2; p++) {
          const ang = (p / (points * 2)) * Math.PI * 2 - Math.PI / 2;
          const rad = p % 2 === 0 ? rOuter : rInner;
          const sx = cx + Math.cos(ang) * rad;
          const sy = cy + Math.sin(ang) * rad;
          if (p === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
