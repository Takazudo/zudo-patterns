import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'emitters',
    label: 'Ping Emitters',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'pingCycles',
    label: 'Ping Cycles',
    min: 1,
    max: 3,
    // Odd-only (1 or 3): an even cycle count makes a 2s half-loop coincide with
    // a whole sub-period, freezing the apparent motion at the loop midpoint.
    step: 2,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sonar-ping-rings — radar-style pings: each emitter spawns thin rings that
 * expand outward from a fixed origin and fade as they grow, like a sonar sweep.
 *
 * Motion: ring radius scrolls outward on loopPhase; per-ring brightness fades
 * with radius so a fresh ring is born at the origin exactly as the outermost
 * one dissolves, giving a continuous ping at t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each emitter draws in its own palette color
export const sonarPingRings: PatternGenerator = {
  name: 'sonar-ping-rings',
  displayName: 'Sonar Ping Rings',
  description: 'Radar-style pings where thin rings expand outward from fixed emitters and fade as they grow, like a sweeping sonar return',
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

    const { width, height, rand } = options;
    const emitters = Math.round(getParam(options, paramDefs, 'emitters'));
    const pingCycles = Math.round(getParam(options, paramDefs, 'pingCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, pingCycles);
    // Fractional progress of a single ping cycle in [0,1).
    const cycle = (phase / (2 * Math.PI)) % 1;

    const maxR = Math.hypot(width, height) * 0.6;
    // Granularity packs more concurrent rings into each emitter's sweep.
    const ringsPerEmitter = Math.max(2, Math.round(4 * granularity));

    ctx.lineCap = 'round';
    for (let e = 0; e < emitters; e++) {
      // rand is structural only: emitter origins and birth offset are fixed for
      // the whole loop.
      const ox = (0.2 + 0.6 * rand()) * width;
      const oy = (0.2 + 0.6 * rand()) * height;
      // Per-emitter birth offset desynchronises the emitters' ring fronts.
      const birthOffset = rand();
      const color = palette[e % palette.length];
      for (let k = 0; k < ringsPerEmitter; k++) {
        // 0.41 stagger is deliberately incommensurate with any 1/N spacing so the
        // visible ring multiset never repeats at a rational fraction of the loop.
        const t = (cycle + birthOffset + k * 0.41) % 1;
        const r = t * maxR;
        if (r < 1) continue;
        const alpha = 1 - t;
        ctx.strokeStyle = withAlpha(color, alpha * alpha);
        ctx.lineWidth = Math.max(1.2, 3 * granularity * (1 - t));
        ctx.beginPath();
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
