import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 18,
    max: 100,
    step: 2,
    defaultValue: 46,
  },
  {
    type: 'slider',
    key: 'maxWeight',
    label: 'Max Line Weight',
    min: 2,
    max: 10,
    step: 0.5,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * grid-weight-breathe — a plain grid whose line weight breathes in and out:
 * verticals and horizontals thicken and thin on offset sine phases, so the
 * lattice seems to inhale and exhale. Lighter lines also fade slightly as they
 * thin, reinforcing the breathing read.
 *
 * Motion: line weights are driven by sines on the loop phase; the phase advances
 * one full cycle over the loop, so it ties seamlessly.
 */
// scheme-mode: indexed — vertical/horizontal lines from fgColors
export const gridWeightBreathe: PatternGenerator = {
  name: 'grid-weight-breathe',
  displayName: 'Grid Weight Breathe',
  description: 'A grid whose line thickness swells and shrinks in a slow breath, the lattice inhaling and exhaling',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const maxWeight = getParam(options, paramDefs, 'maxWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(8, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const vColor = palette[0];
    const hColor = palette[palette.length > 1 ? 1 : 0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const phase = loopPhase(options.timeSec, 4, 1);
    // Verticals and horizontals breathe out of phase. The constant offsets are
    // deliberately not multiples of π so the half-loop frame (t = duration/2)
    // differs from the t=0 frame — sin alone would alias them to the same value.
    const vT = (Math.sin(phase + 0.9) + 1) / 2;
    const hT = (Math.sin(phase + 0.9 + Math.PI * 0.66) + 1) / 2;

    const minWeight = 0.75;
    const vWeight = minWeight + (maxWeight - minWeight) * vT;
    const hWeight = minWeight + (maxWeight - minWeight) * hT;

    ctx.lineCap = 'butt';

    // Vertical lines.
    ctx.strokeStyle = withAlpha(vColor, 0.45 + 0.55 * vT);
    ctx.lineWidth = vWeight;
    for (let c = -2; c < cols - 2; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // Horizontal lines.
    ctx.strokeStyle = withAlpha(hColor, 0.45 + 0.55 * hT);
    ctx.lineWidth = hWeight;
    for (let r = -2; r < rows - 2; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
