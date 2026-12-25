import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'angle',
    label: 'Gradient Angle',
    min: 0,
    max: 180,
    step: 5,
    defaultValue: 45,
  },
  {
    type: 'slider',
    key: 'softness',
    label: 'Blend Softness',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * gradient-hue-cycle — a smooth two-stop linear gradient whose endpoint colors
 * continuously rotate through the foreground palette, so the whole sheet slowly
 * cross-fades from one color pairing to the next.
 *
 * Motion: the palette read position advances by a whole number of palette steps
 * over the 4s loop, so the color pairing at t=4s matches t=0.
 */
// scheme-mode: indexed — gradient endpoints rotate through fgColors over time
export const gradientHueCycle: PatternGenerator = {
  name: 'gradient-hue-cycle',
  displayName: 'Gradient Hue Cycle',
  description: 'A linear gradient whose two endpoint colors continuously cross-fade through the palette, cycling the whole sheet',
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
    const angleDeg = getParam(options, paramDefs, 'angle');
    const softness = getParam(options, paramDefs, 'softness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, 1);
    // Read position advances exactly `palette.length` steps per loop (seamless).
    const cyclePos = (phase / (Math.PI * 2)) * palette.length;

    const colorAt = (offset: number): string => {
      const u = cyclePos + offset;
      const lo = ((Math.floor(u) % palette.length) + palette.length) % palette.length;
      const hi = (lo + 1) % palette.length;
      return lerpColor(palette[lo], palette[hi], u - Math.floor(u));
    };

    const angle = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    // Granularity scales the number of color bands across the gradient axis:
    // higher granularity = more, finer bands = smoother transition.
    const bands = Math.max(16, Math.floor(48 * granularity));

    // Three palette stops sampled around the cycle for a rich cross-fade.
    const cA = colorAt(0);
    const cB = colorAt(palette.length / 2);
    const cC = colorAt(palette.length);

    // Projection extent along the gradient axis (covers all four corners).
    const corners = [
      [0, 0], [width, 0], [0, height], [width, height],
    ];
    let minP = Infinity;
    let maxP = -Infinity;
    for (const [px, py] of corners) {
      const p = px * dx + py * dy;
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
    }
    const span = maxP - minP || 1;

    const proj = (x: number, y: number): number => (x * dx + y * dy - minP) / span;
    // Bias the blend curve by softness without ever leaving [0,1].
    const shade = (t: number): string => {
      const eased = Math.pow(Math.min(1, Math.max(0, t)), 1 / softness);
      return eased < 0.5
        ? lerpColor(cA, cB, eased * 2)
        : lerpColor(cB, cC, (eased - 0.5) * 2);
    };

    // Paint a grid of cells; each cell's color comes from its projection onto
    // the gradient axis, so both X and Y contribute (true diagonal gradient).
    const cols = Math.max(bands, Math.ceil(width / 4));
    const rows = Math.max(bands, Math.ceil(height / 4));
    const cw = width / cols + 1;
    const ch = height / rows + 1;
    for (let r = 0; r <= rows; r++) {
      const y = (r / rows) * height;
      for (let c = 0; c <= cols; c++) {
        const x = (c / cols) * width;
        ctx.fillStyle = shade(proj(x, y));
        ctx.fillRect(x, y, cw, ch);
      }
    }
  },
};
