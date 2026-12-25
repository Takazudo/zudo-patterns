import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petals',
    label: 'Rose Petals (n)',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'walkSpan',
    label: 'Walk Span',
    min: 20,
    max: 80,
    step: 5,
    defaultValue: 40,
  },
  granularityParam(),
];

/**
 * maurer-rose-walk — a Maurer rose, whose chord lace is built by walking around
 * a rose curve in fixed angular steps; here the walk-degree d sweeps over the
 * loop so the straight-line web continuously re-weaves into new moiré lattices.
 *
 * Motion: the walk-degree offset = loopPhase remapped to a degree window,
 * returning to its start at t=4s so the lace at t=0 equals that at t=4s.
 */
// scheme-mode: indexed — the chord web cycles through fgColors as it re-weaves
export const maurerRoseWalk: PatternGenerator = {
  name: 'maurer-rose-walk',
  displayName: 'Maurer Rose Walk',
  description: 'A Maurer rose whose walk-degree sweeps over the loop, the straight-chord web endlessly re-weaving into shifting moiré lattices across a rose curve',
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
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const walkSpan = getParam(options, paramDefs, 'walkSpan');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const radius = minDim * 0.46;

    // Granularity sets the number of chord steps in the walk — more steps draw a
    // denser, finer web.
    const steps = Math.max(180, Math.floor(360 * granularity));

    const phase = loopPhase(options.timeSec, 4, 1);
    // Base walk-degree wanders across a span over the loop (degrees).
    const baseDeg = 71 + (phase / (Math.PI * 2)) * walkSpan;
    const dRad = (baseDeg * Math.PI) / 180;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    ctx.lineWidth = Math.max(0.6, minDim * 0.004);

    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i <= steps + 4; i++) {
      if (i > steps) break;
      const theta = i * dRad;
      const r = radius * Math.sin(petals * theta);
      const x = cx + r * Math.cos(theta);
      const y = cy + r * Math.sin(theta);
      if (i > 0) {
        ctx.strokeStyle = withAlpha(palette[i % palette.length], 0.7);
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      prevX = x;
      prevY = y;
    }
  },
};
