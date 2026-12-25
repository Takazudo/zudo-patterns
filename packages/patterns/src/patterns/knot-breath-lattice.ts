import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'knots',
    label: 'Knot Count',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * knot-breath-lattice — a lattice of square-knot loops that breathe, each closed
 * over-under loop expanding and contracting from its own centre in unison.
 *
 * Motion: every knot's radius is modulated by a cosine that completes integer
 * cycles over the 4s loop (seamless); at t=0 the lattice rests at full size.
 */
// scheme-mode: indexed — each knot ring takes a rotating fgColors entry
export const knotBreathLattice: PatternGenerator = {
  name: 'knot-breath-lattice',
  displayName: 'Knot Breath Lattice',
  description: 'A lattice of square-knot loops that breathe in unison, each closed over-and-under ring expanding and contracting from its own centre',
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

    const phase = loopPhase(options.timeSec, 4, breathCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cellW = width / knots;
    const cellH = height / knots;
    const baseR = Math.min(cellW, cellH) * 0.4;
    // Granularity refines the loop sample count per knot.
    const samples = Math.max(48, Math.floor(96 * granularity));
    // Breathing scale: 1.0 at t=0, dipping with the cosine.
    const breath = 0.72 + 0.28 * Math.cos(phase);

    for (let gy = 0; gy < knots + 4; gy++) {
      if (gy >= knots) break;
      for (let gx = 0; gx < knots + 4; gx++) {
        if (gx >= knots) break;
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        const r = baseR * breath;
        const color = palette[(gx + gy) % palette.length];
        const accent = palette[(gx + gy + 2) % palette.length];

        ctx.lineWidth = Math.max(2, baseR * 0.2);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const t = (i / samples) * Math.PI * 2;
          // A four-petal square-knot loop (lemniscate-like) per cell.
          const rr = r * (0.7 + 0.3 * Math.cos(4 * t));
          const px = cx + rr * Math.cos(t);
          const py = cy + rr * Math.sin(t);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = lerpColor(color, accent, 0.3);
        ctx.stroke();
      }
    }
  },
};
