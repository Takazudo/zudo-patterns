import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sett',
    label: 'Sett Size',
    min: 18,
    max: 80,
    step: 1,
    defaultValue: 44,
  },
  {
    type: 'slider',
    key: 'glowCycles',
    label: 'Glow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'baseAlpha',
    label: 'Thread Alpha',
    min: 0.3,
    max: 0.75,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * tartan-weave-glow — a multi-stripe tartan sett (a repeating block of wide and
 * narrow translucent stripes in several palette colors, crossed vertically and
 * horizontally) whose threads warm with a traveling glow: a brightness wave rolls
 * across the sett so successive stripe bundles flush lighter and dim again, as if
 * a light passes behind the woven cloth. Stripe layout and alpha overlap are fixed;
 * only a per-stripe lighten amount travels. Distinct from tartan-slide (which
 * TRANSLATES the sett) and tartan-shift-glow — here the sett is static and a
 * brightness wavefront crosses it.
 */
// scheme-mode: indexed — multi-color tartan sett, a brightness wave travels across the threads
export const tartanWeaveGlow: PatternGenerator = {
  name: 'tartan-weave-glow',
  displayName: 'Tartan Weave Glow',
  description: 'A multi-color tartan sett over which a warm brightness wave rolls, flushing successive thread bundles lighter then dim as if backlit',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const sett = getParam(options, paramDefs, 'sett') / granularity;
    const glowCycles = Math.round(getParam(options, paramDefs, 'glowCycles'));
    const baseAlpha = getParam(options, paramDefs, 'baseAlpha');

    // The sett: fractional stripe boundaries × color index within one repeat.
    // Widths sum to 1; this is a compact stand-in for a real tartan thread count.
    const stripes: { start: number; end: number; colorIdx: number }[] = [
      { start: 0.0, end: 0.28, colorIdx: 0 },
      { start: 0.28, end: 0.4, colorIdx: 1 },
      { start: 0.4, end: 0.62, colorIdx: 2 },
      { start: 0.62, end: 0.72, colorIdx: 1 },
      { start: 0.72, end: 1.0, colorIdx: 3 },
    ];

    const phase = loopPhase(options.timeSec, 4, glowCycles);

    const len = fgColors.length;
    const { ox, oy } = centeredGridOrigin(width, height, sett);
    const colsN = Math.ceil(width / sett) + 2;
    const rowsN = Math.ceil(height / sett) + 2;

    const paint = (axis: 'v' | 'h') => {
      const limit = axis === 'v' ? colsN : rowsN;
      const origin = axis === 'v' ? ox : oy;
      for (let rep = -1; rep < limit; rep++) {
        for (const s of stripes) {
          const a = (rep + s.start) * sett + origin;
          const b = (rep + s.end) * sett + origin;
          // Glow position keyed to the stripe's center across the canvas.
          const center = (a + b) / 2;
          const span = axis === 'v' ? width : height;
          const g = (Math.sin((center / span) * Math.PI * 2 - phase) + 1) / 2;
          const col = lighten(fgColors[wrapIndex(s.colorIdx, len)], g * 0.5);
          ctx.fillStyle = withAlpha(col, baseAlpha);
          if (axis === 'v') ctx.fillRect(a, 0, b - a, height);
          else ctx.fillRect(0, a, width, b - a);
        }
      }
    };

    paint('v');
    paint('h');
  },
};
