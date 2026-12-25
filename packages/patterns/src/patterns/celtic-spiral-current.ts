import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reps',
    label: 'Spiral Reps',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'turns',
    label: 'Spiral Turns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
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
 * celtic-spiral-current — a grid of triple-armed Celtic spirals whose coils
 * appear to swirl inward as a bright "current" of light travels along each
 * spiral arm from rim to centre.
 *
 * Motion: a phase shifts a moving bright band along the arc-length parameter of
 * each spiral, so light flows along the coils. A second rotation phase slowly
 * turns the whole spiral so t=0 is mid-motion. Integer flowCycles over 4s keep
 * the travelling band loop-seamless.
 */
// scheme-mode: indexed — each spiral arm takes its own fgColor; bright band lightens it
export const celticSpiralCurrent: PatternGenerator = {
  name: 'celtic-spiral-current',
  displayName: 'Celtic Spiral Current',
  description: 'A grid of triple-armed Celtic spirals whose coils swirl inward as a bright current of light travels along each arm from rim to centre',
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
    const turns = Math.round(getParam(options, paramDefs, 'turns'));
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const flowPhase = loopPhase(options.timeSec, 4, flowCycles);
    const rotPhase = loopPhase(options.timeSec, 4, 1) * 0.25;
    const cell = Math.max(width, height) / Math.max(1, reps * granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const maxR = cell * 0.42;
    const steps = Math.max(40, Math.floor(turns * 20));
    const arms = 3;

    ctx.lineCap = 'round';
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        for (let a = 0; a < arms; a++) {
          const armBase = rotPhase + (a * (Math.PI * 2)) / arms;
          const baseColor = palette[a % palette.length];
          for (let s = 0; s < steps; s++) {
            const f = s / steps;
            const rad = maxR * f;
            const ang = armBase + f * turns * Math.PI * 2;
            const px = cx + Math.cos(ang) * rad;
            const py = cy + Math.sin(ang) * rad;
            // Travelling bright band: closeness of this point's arc-length to the
            // moving crest determines brightness/alpha.
            const crest = (Math.sin(f * Math.PI * 2 * turns - flowPhase) + 1) / 2;
            const bright = crest * crest;
            ctx.fillStyle = withAlpha(baseColor, 0.25 + bright * 0.7);
            const dot = Math.max(1, cell * 0.03 * (0.6 + bright * 0.8));
            ctx.beginPath();
            ctx.arc(px, py, dot, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
