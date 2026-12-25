import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Range Rings',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sweeping-radar — a radar / sonar scope: concentric range rings and radial
 * spokes with a rotating sweep wedge that leaves a fading afterglow trail.
 * Fixed blips light up brightly as the sweep line passes over them and then
 * decay, exactly like a PPI radar display.
 *
 * Motion: the sweep angle advances a whole number of revolutions over the 4s
 * loop (loopPhase), so the scope at t=0 matches t=4s.
 */
// scheme-mode: indexed — sweep + blips drawn in fgColors over a ring grid
export const sweepingRadar: PatternGenerator = {
  name: 'sweeping-radar',
  displayName: 'Sweeping Radar',
  description: 'A radar PPI scope with concentric range rings and radial spokes, a rotating sweep wedge trailing a fading afterglow, and fixed blips that flare as the line passes and then decay',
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
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, sweepCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const grid = palette[palette.length - 1];
    const sweepColor = palette[0];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;

    // Range rings — granularity scales how many subdivisions are drawn.
    const effRings = Math.max(2, Math.round(rings * granularity));
    ctx.lineWidth = 1;
    ctx.strokeStyle = withAlpha(grid, 0.35);
    for (let r = 1; r <= effRings; r++) {
      ctx.beginPath();
      ctx.arc(cx, cy, (r / effRings) * maxR, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Radial spokes.
    const spokes = 12;
    for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
      ctx.stroke();
    }

    // Fading afterglow wedge: a fan of wedge slices behind the sweep, alpha
    // decaying with angular distance.
    const trail = 28;
    for (let i = trail; i >= 0; i--) {
      const a0 = phase - i * 0.05;
      const a1 = a0 + 0.05;
      const alpha = (1 - i / trail) * 0.4;
      ctx.fillStyle = withAlpha(sweepColor, alpha);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, maxR, a0, a1 + 0.01);
      ctx.closePath();
      ctx.fill();
    }
    // Bright leading edge.
    ctx.strokeStyle = sweepColor;
    ctx.lineWidth = Math.max(1.5, 2.2 * granularity);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(phase) * maxR, cy + Math.sin(phase) * maxR);
    ctx.stroke();

    // Fixed blips — structural positions; brightness depends on how recently
    // the sweep crossed each blip's angle.
    const blipCount = 7;
    for (let b = 0; b < blipCount; b++) {
      const ba = (b / blipCount) * Math.PI * 2 + 0.4;
      const br = (0.3 + 0.65 * ((b * 0.37) % 1)) * maxR * 0.85;
      const bx = cx + Math.cos(ba) * br;
      const by = cy + Math.sin(ba) * br;
      // Angular gap since the sweep last passed this blip, in [0, 2π).
      let gapA = (phase - ba) % (Math.PI * 2);
      if (gapA < 0) gapA += Math.PI * 2;
      const glow = Math.max(0, 1 - gapA / (Math.PI * 1.2));
      if (glow <= 0) continue;
      const color = palette[(b + 1) % palette.length];
      ctx.fillStyle = withAlpha(color, 0.3 + glow * 0.7);
      ctx.beginPath();
      ctx.arc(bx, by, Math.max(2, 3.5 * granularity) * (0.6 + glow), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
