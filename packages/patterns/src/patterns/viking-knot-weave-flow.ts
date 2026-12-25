import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reps',
    label: 'Weave Reps',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Flow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * viking-knot-weave-flow — a continuous interlaced Viking knotwork weave drawn as
 * two sets of sinusoidal cords crossing over and under, with a bright "flow"
 * travelling along the cords so the whole braid looks like it is being woven and
 * pulled taut in real time.
 *
 * Motion: a phase advances a travelling bright crest along each cord's arc length;
 * a second slow phase shifts the weave laterally so t=0 is mid-flow. The two cord
 * families flow in opposite directions, breaking any half-loop self-symmetry.
 * Integer flowCycles over 4s keep the travelling crest loop-seamless.
 */
// scheme-mode: indexed — the two crossing cord families take two fgColors; flow lightens them
export const vikingKnotWeaveFlow: PatternGenerator = {
  name: 'viking-knot-weave-flow',
  displayName: 'Viking Knot Weave Flow',
  description: 'A continuous interlaced Viking knotwork braid of cords crossing over and under, with a bright flow travelling along them as if the weave is pulled taut',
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
    const reps = Math.round(getParam(options, paramDefs, 'reps'));
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const flowPhase = loopPhase(options.timeSec, 4, flowCycles);
    const latPhase = loopPhase(options.timeSec, 4, 1) * 0.5;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const effReps = Math.max(1, reps * granularity);
    const cellW = width / effReps;
    const amp = cellW * 0.45;
    const cordA = palette[0 % palette.length];
    const cordB = palette[1 % palette.length];

    const rows = Math.ceil(height / cellW) + 4;
    const steps = Math.max(64, Math.floor(width / 3));

    ctx.lineCap = 'round';

    // Two cord families: one waving down-right, one down-left, crossing to form
    // the over/under interlace. Each is a chain of bright dots whose alpha is
    // driven by a travelling crest moving along the path.
    const drawFamily = (dir: number, color: string, rowOffset: number) => {
      for (let row = -2; row < rows; row++) {
        const baseY = row * cellW + rowOffset * cellW;
        for (let s = 0; s < steps; s++) {
          const fx = s / steps;
          const x = fx * width;
          // Sinusoidal cord; lateral phase makes the weave shift over time.
          const y = baseY + Math.sin(dir * fx * Math.PI * 2 * effReps + latPhase * dir) * amp;
          // Travelling bright crest along arc length, opposite per family.
          const crest = (Math.sin(dir * fx * Math.PI * 2 * effReps - flowPhase * dir) + 1) / 2;
          const bright = crest * crest;
          ctx.fillStyle = withAlpha(color, 0.22 + bright * 0.7);
          const dot = Math.max(1, cellW * 0.06 * (0.7 + bright * 0.7));
          ctx.beginPath();
          ctx.arc(x, y, dot, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    drawFamily(1, cordA, 0.5);
    drawFamily(-1, cordB, 0.5);
  },
};
