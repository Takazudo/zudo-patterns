import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Weight',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * grid-draw-on — a lattice that draws itself: vertical lines stretch downward
 * from the top and horizontal lines extend rightward from the left, each line's
 * pen-tip racing across the canvas, then retracting, so the grid perpetually
 * sketches and un-sketches itself.
 *
 * Motion: progress = (1−cos(phase))/2 ∈ [0,1] drives every line's drawn length;
 * phase = one full cosine cycle over 4s, so the grid is fully erased at t=0 and
 * t=4s alike (seamless).
 */
// scheme-mode: indexed — verticals draw in fg[0], horizontals in fg[1]
export const gridDrawOn: PatternGenerator = {
  name: 'grid-draw-on',
  displayName: 'Grid Draw-On',
  description: 'A lattice that animates itself into being — vertical lines grow downward and horizontals extend rightward as if drawn by a racing pen, then retract and redraw on loop',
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
    const lineWidth = Math.round(getParam(options, paramDefs, 'lineWidth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const vColor = fgColors[0] ?? bg;
    const hColor = fgColors[1] ?? vColor;

    const cell = Math.max(10, 24 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const progress = (1 - Math.cos(phase)) / 2;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    ctx.strokeStyle = withAlpha(vColor, 0.85);
    ctx.beginPath();
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height * progress);
    }
    ctx.stroke();

    ctx.strokeStyle = withAlpha(hColor, 0.85);
    ctx.beginPath();
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.moveTo(0, y);
      ctx.lineTo(width * progress, y);
    }
    ctx.stroke();
  },
};
