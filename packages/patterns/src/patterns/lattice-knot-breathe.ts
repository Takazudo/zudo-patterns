import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'knots',
    label: 'Knot Grid',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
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
 * lattice-knot-breathe — a grid of small interlocking square knots whose loop
 * radii inhale and exhale together, so the whole knotwork lattice appears to
 * breathe in place without translating.
 *
 * Motion: the breathing radius is a cosine of an integer-cycle phase over the
 * 4s loop (seamless). A half-cycle offset places the still frame mid-breath.
 */
// scheme-mode: indexed — the two interlocking loops take two fgColors entries
export const latticeKnotBreathe: PatternGenerator = {
  name: 'lattice-knot-breathe',
  displayName: 'Lattice Knot Breathe',
  description: 'A grid of interlocking square knots whose woven loops swell and shrink in unison, making the whole knotwork lattice gently breathe',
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
    const knots = Math.round(getParam(options, paramDefs, 'knots'));
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Half-cycle offset places the still frame mid-breath.
    const phase = loopPhase(options.timeSec, 4, breathCycles) + Math.PI;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const n = Math.max(2, Math.round(knots * granularity));
    const cellW = width / n;
    const cellH = height / n;
    const baseR = Math.min(cellW, cellH) * 0.34;
    const breath = 0.5 + 0.5 * Math.cos(phase);
    const r = baseR * (0.7 + 0.5 * breath);
    const samples = Math.max(40, Math.floor(72 * granularity));

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.min(cellW, cellH) * 0.1;

    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        const c0 = palette[(gx + gy) % palette.length];
        const c1 = palette[(gx + gy + 1) % palette.length];

        // Each knot = two overlapping loops drawn as offset lemniscates.
        for (let loop = 0; loop < 2; loop++) {
          ctx.strokeStyle = lerpColor(loop === 0 ? c0 : c1, '#ffffff', breath * 0.4);
          const ang = (loop * Math.PI) / 2;
          ctx.beginPath();
          for (let i = 0; i <= samples; i++) {
            const t = (i / samples) * Math.PI * 2;
            const x = cx + Math.cos(t + ang) * r;
            const y = cy + Math.sin(2 * t + ang) * r * 0.6;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }
    }
  },
};
