import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lanes',
    label: 'Sennit Lanes',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'runCycles',
    label: 'Runner Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sennit-runner-braid — a flat sennit (square/cobra-knot style) braid running
 * vertically down the canvas; a bright "runner" knot bead travels down the
 * braid, leaving a fading trail of recently-tied knots behind it.
 *
 * Motion: the runner descends by an integer number of knot spacings over the 4s
 * loop, wrapping seamlessly. A phase offset places the still frame mid-run.
 */
// scheme-mode: indexed — alternating sennit knots take two fgColors entries
export const sennitRunnerBraid: PatternGenerator = {
  name: 'sennit-runner-braid',
  displayName: 'Sennit Runner Braid',
  description: 'A flat macrame sennit braid down which a glowing knot bead runs, trailing a fading wake of freshly tied knots',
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
    const lanes = Math.round(getParam(options, paramDefs, 'lanes'));
    const runCycles = Math.round(getParam(options, paramDefs, 'runCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Phase offset places the still frame mid-run.
    const phase = loopPhase(options.timeSec, 4, runCycles) + Math.PI;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const laneW = width / lanes;
    const knotsPerLane = Math.max(6, Math.floor(10 * granularity));
    const knotH = height / knotsPerLane;
    const runFrac = (((phase / (Math.PI * 2 * runCycles)) % 1) + 1) % 1;

    ctx.lineCap = 'round';

    for (let l = 0; l < lanes; l++) {
      const xMid = (l + 0.5) * laneW;
      const c0 = palette[l % palette.length];
      const c1 = palette[(l + 1) % palette.length];
      const lanePhaseFrac = (l / lanes) / runCycles;

      // The sennit braid: alternating knots that pinch left/right.
      for (let k = 0; k < knotsPerLane; k++) {
        const yc = (k + 0.5) * knotH;
        const side = k % 2 === 0 ? -1 : 1;
        const c = k % 2 === 0 ? c0 : c1;
        // Distance (wrapped 0..1) of this knot below the runner head.
        const knotFrac = (k + 0.5) / knotsPerLane;
        let behind = (runFrac - lanePhaseFrac - knotFrac) % 1;
        if (behind < 0) behind += 1;
        const glow = Math.max(0, 1 - behind * 4);

        const w = laneW * 0.6;
        ctx.fillStyle = lerpColor(c, '#ffffff', glow * 0.85);
        ctx.beginPath();
        ctx.ellipse(xMid + side * laneW * 0.12, yc, w * 0.5, knotH * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
