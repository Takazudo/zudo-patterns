import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Glyph Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'morphCycles',
    label: 'Morph Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * morphing-cross-star — a grid of glyphs that continuously morph between a plus
 * cross and a four-point star and back. Each glyph is drawn as 8 vertices whose
 * radii interpolate between the cross profile and the star profile; the inner
 * radius and the color both blend across the morph, so the shape AND tint shift
 * together. Checkerboard cells morph in anti-phase for a rippling effect.
 *
 * Motion: a triangle-wave of loopPhase drives the cross↔star blend; integer
 * cycles over 4s make t=0 ≡ t=4s (seamless).
 */
// scheme-mode: indexed — morph blends between two foreground colors per cell
export const morphingCrossStar: PatternGenerator = {
  name: 'morphing-cross-star',
  displayName: 'Morphing Cross-Star',
  description: 'A grid of glyphs continuously morphing between a plus cross and a four-point star, with shape and tint blending together and checkerboard cells in anti-phase',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const cycles = Math.round(getParam(options, paramDefs, 'morphCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    const tri = Math.abs(((phase / Math.PI) % 2) - 1); // 0..1..0 triangle wave
    const outer = cell * 0.42;
    // Cross has a fat waist (high inner ratio); star has a thin waist.
    const innerCross = outer * 0.5;
    const innerStar = outer * 0.16;

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < effCols + 2; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        // Anti-phase on the checkerboard for the ripple.
        const local = (gx + gy) % 2 === 0 ? tri : 1 - tri;
        const inner = innerCross + (innerStar - innerCross) * local;
        const idx = ((gx + gy * 2 + 3) % palette.length + palette.length) % palette.length;
        const c0 = palette[idx];
        const c1 = palette[(idx + 1) % palette.length];
        ctx.fillStyle = lerpColor(c0, c1, local);
        ctx.beginPath();
        for (let p = 0; p < 8; p++) {
          const r = p % 2 === 0 ? outer : inner;
          const a = (p / 8) * Math.PI * 2 - Math.PI / 2;
          const x = cx + Math.cos(a) * r;
          const y = cy + Math.sin(a) * r;
          if (p === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
