import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cell',
    label: 'Dial Spacing',
    min: 28,
    max: 60,
    step: 1,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'arcs',
    label: 'Arcs Per Dial',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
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
 * rotating-arc-segments — a grid of dials, each a ring drawn as a few broken
 * arc segments with gaps; the arcs rotate around the dial center like loading
 * spinners, every dial offset so the field shimmers asynchronously.
 *
 * Motion: each dial's start angle advances with loopPhase plus a per-cell phase
 * offset; integer cycles return every arc to its start at t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each dial cell picks its palette color by grid index
export const rotatingArcSegments: PatternGenerator = {
  name: 'rotating-arc-segments',
  displayName: 'Rotating Arc Segments',
  description: 'A grid of broken-ring dials whose gapped arc segments spin around their centers like loading spinners, each dial offset for a shimmering field',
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
    const baseCell = getParam(options, paramDefs, 'cell');
    const arcs = Math.round(getParam(options, paramDefs, 'arcs'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity tightens dial spacing: bigger granularity = more, smaller dials.
    const cell = Math.max(16, baseCell / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const ringR = cell * 0.34;
    // Each arc spans a fraction of the circle, leaving a gap between segments.
    const arcSpan = (Math.PI * 2) / arcs * 0.62;

    ctx.lineCap = 'butt';
    ctx.lineWidth = Math.max(2, cell * 0.07);
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + ox + cell / 2;
        const cy = r * cell + oy + cell / 2;
        const start = phase + (c - r) * 0.5;
        ctx.strokeStyle = palette[((c + r * 3) % palette.length + palette.length) % palette.length];
        for (let a = 0; a < arcs; a++) {
          const a0 = start + (a / arcs) * Math.PI * 2;
          ctx.beginPath();
          ctx.arc(cx, cy, ringR, a0, a0 + arcSpan);
          ctx.stroke();
        }
      }
    }
  },
};
