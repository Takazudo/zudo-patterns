import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stops',
    label: 'Color Stops',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'angle',
    label: 'Diagonal Angle',
    min: 0,
    max: 90,
    step: 5,
    defaultValue: 45,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * diagonal-gradient-pan — a smooth multi-stop gradient laid along a diagonal axis
 * that slowly pans, so the color bands slide steadily across the canvas without
 * any visible seam.
 *
 * Motion: the gradient's coordinate offset advances by exactly one full band
 * period over the 4s loop, so t=0 and t=4s show the identical band positions.
 */
// scheme-mode: indexed — fg color stops panned along a diagonal axis
export const diagonalGradientPan: PatternGenerator = {
  name: 'diagonal-gradient-pan',
  displayName: 'Diagonal Gradient Pan',
  description: 'A smooth multi-stop gradient along a diagonal axis whose color bands slide steadily across the canvas',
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
    const stops = Math.round(getParam(options, paramDefs, 'stops'));
    const angleDeg = getParam(options, paramDefs, 'angle');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ring: string[] = [];
    for (let i = 0; i <= stops; i++) {
      ring.push(palette[(i + colorOffset) % palette.length]);
    }

    const ang = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    // Project every pixel onto the diagonal; this is the span the band cycle covers.
    const span = Math.abs(dx) * width + Math.abs(dy) * height;
    // One full pan over the loop keeps t=0 ≡ t=4s.
    const pan = (loopPhase(options.timeSec, 4, 1) / (Math.PI * 2)) % 1;

    // Granularity scales horizontal sampling resolution: higher = finer columns.
    const step = Math.max(1, Math.round(2 / granularity));
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const proj = (x * dx + y * dy) / span;
        const u = ((proj + pan) * stops) % stops;
        const uu = ((u % stops) + stops) % stops;
        const lo = Math.floor(uu);
        const frac = uu - lo;
        ctx.fillStyle = lerpColor(ring[lo], ring[lo + 1], frac);
        ctx.fillRect(x, y, step + 1, step + 1);
      }
    }
  },
};
