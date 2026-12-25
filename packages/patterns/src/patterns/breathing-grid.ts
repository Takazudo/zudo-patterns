import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathDepth',
    label: 'Breath Depth',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * breathing-grid — a square lattice whose cell size expands and contracts
 * smoothly, the whole grid inhaling and exhaling about the canvas center so
 * lines drift outward then draw back in without the corners detaching.
 *
 * Motion: cell = base · (1 − amp·cos(phase)), phase = one full cosine cycle over
 * 4s, so t=0 and t=4s share the same (contracted) cell size (seamless) while the
 * mid-loop frame is fully expanded. Anchored at center so growth is symmetric.
 */
// scheme-mode: indexed — vertical lines use fg[0], horizontal lines use fg[1]
export const breathingGrid: PatternGenerator = {
  name: 'breathing-grid',
  displayName: 'Breathing Grid',
  description: 'A square lattice that rhythmically inhales and exhales — cell spacing swells outward then contracts inward about the canvas center in a smooth sine breath',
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
    const breathDepth = Math.round(getParam(options, paramDefs, 'breathDepth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const vColor = fgColors[0] ?? bg;
    const hColor = fgColors[1] ?? vColor;

    const phase = loopPhase(options.timeSec, 4, 1);
    const amp = 0.08 * breathDepth;
    const base = Math.max(8, 22 / granularity);
    const cell = base * (1 - amp * Math.cos(phase));

    const cx = width / 2;
    const cy = height / 2;
    // Phase-align the origin to center so the breath grows symmetrically.
    const ox = cx - Math.round(cx / cell) * cell;
    const oy = cy - Math.round(cy / cell) * cell;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = withAlpha(vColor, 0.7);
    ctx.beginPath();
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    ctx.stroke();

    ctx.strokeStyle = withAlpha(hColor, 0.7);
    ctx.beginPath();
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  },
};
