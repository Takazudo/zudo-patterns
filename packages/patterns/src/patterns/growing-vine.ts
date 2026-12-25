import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'vines',
    label: 'Vine Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'segments',
    label: 'Tendril Segments',
    min: 12,
    max: 28,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'growCycles',
    label: 'Grow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * growing-vine — coiling tendrils that creep upward, the curling tip extending
 * one segment at a time then retracting, so each vine visibly grows and recoils
 * over the 4s loop. Small leaves sprout along the grown portion only.
 *
 * Motion: a `grow ∈ [0,1]` envelope (½−½·cos(phase)) gates how many segments of
 * each tendril are drawn; the coil angle also advances with grow, so the tip
 * spirals as it climbs. t=0 = bare stub, seamless at t=4s.
 */
// scheme-mode: indexed — each vine + its leaves take a rotating fgColor
export const growingVine: PatternGenerator = {
  name: 'growing-vine',
  displayName: 'Growing Vine',
  description: 'Coiling tendrils that creep upward one spiralling segment at a time then recoil, sprouting small leaves only along the grown length',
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
    const vines = Math.round(getParam(options, paramDefs, 'vines'));
    const segments = Math.round(getParam(options, paramDefs, 'segments'));
    const growCycles = Math.round(getParam(options, paramDefs, 'growCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, growCycles);
    const grow = 0.5 - 0.5 * Math.cos(phase);

    // Granularity controls segment step length — coarser = longer, reachier vines.
    const step = (height / segments) * 1.4 * Math.min(1.5, granularity);
    const spacing = width / vines;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let v = 0; v < vines + 4; v++) {
      if (v >= vines) break;
      const rootX = spacing * (v + 0.5);
      const rootY = height + 2;
      const color = palette[v % palette.length];
      // Phase-stagger each vine so they don't grow in lockstep.
      const localGrow = Math.min(1, grow + (v % 2 === 0 ? 0 : 0.12));
      const grown = Math.max(1, Math.floor((segments) * localGrow));

      let x = rootX;
      let y = rootY;
      let dir = -Math.PI / 2;

      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.2, 2.4 * Math.min(2, granularity));
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < segments + 4; s++) {
        if (s >= grown) break;
        // Coil: the heading rotates a little more each segment, tightening near the tip.
        dir += 0.18 + 0.12 * Math.sin(s * 0.5) + localGrow * 0.04;
        x += Math.cos(dir) * step;
        y += Math.sin(dir) * step;
        ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Leaves on grown segments — a tiny pair every few steps.
      ctx.fillStyle = palette[(v + 1) % palette.length];
      let lx = rootX;
      let ly = rootY;
      let ld = -Math.PI / 2;
      for (let s = 0; s < grown; s++) {
        ld += 0.18 + 0.12 * Math.sin(s * 0.5) + localGrow * 0.04;
        lx += Math.cos(ld) * step;
        ly += Math.sin(ld) * step;
        if (s % 3 === 0 && s > 0) {
          const leafR = step * 0.5;
          ctx.beginPath();
          ctx.ellipse(lx, ly, leafR, leafR * 0.5, ld + Math.PI / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
