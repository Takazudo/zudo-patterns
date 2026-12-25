import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reps',
    label: 'Triquetra Reps',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * triquetra-pulse — a grid of triquetra (Trinity-knot) glyphs, each made of
 * three overlapping vesica arcs, that breathe in and out as their stroke
 * weight and glow swell with the pulse.
 *
 * Motion: a single phase scales every arc's line width and radius about its
 * own centre and lights the lobes in sequence, so the trinity knots pulse like
 * a heartbeat. Integer pulseCycles over 4s give a seamless loop.
 */
// scheme-mode: indexed — each of the three lobes takes its own fgColor
export const triquetraPulse: PatternGenerator = {
  name: 'triquetra-pulse',
  displayName: 'Triquetra Pulse',
  description: 'A grid of three-lobed triquetra Trinity knots that swell and contract in a breathing pulse, their lobes lighting in sequence',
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
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const cell = Math.max(width, height) / Math.max(1, reps * granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        const baseR = cell * 0.27;
        // Three vesica circles whose centres sit on an equilateral triangle.
        for (let i = 0; i < 3; i++) {
          const lobePhase = phase + (i * (Math.PI * 2)) / 3;
          const swell = (Math.sin(lobePhase) + 1) / 2;
          const ang = (i * (Math.PI * 2)) / 3 - Math.PI / 2;
          const ox = cx + Math.cos(ang) * baseR * 0.62;
          const oy = cy + Math.sin(ang) * baseR * 0.62;
          ctx.strokeStyle = withAlpha(palette[i % palette.length], 0.5 + swell * 0.5);
          ctx.lineWidth = Math.max(1, baseR * (0.12 + swell * 0.14));
          ctx.beginPath();
          ctx.arc(ox, oy, baseR * (0.9 + swell * 0.18), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  },
};
