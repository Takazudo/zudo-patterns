import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 16,
    max: 90,
    step: 2,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'waveTightness',
    label: 'Wave Tightness',
    min: 0.2,
    max: 2,
    step: 0.1,
    defaultValue: 0.8,
  },
  granularityParam(),
];

/**
 * row-color-wave — a full grid whose row cells are tinted by a colour wave that
 * travels horizontally. Each cell's colour is sampled from the fg palette at a
 * position driven by (column + travelling phase), so a band of colour rolls
 * along every row and wraps around.
 *
 * Motion: the sample phase advances by an integer number of palette cycles over
 * the loop, so the colour wave returns to its start (seamless).
 */
// scheme-mode: blended — cell colors interpolate across the full fg palette
export const rowColorWave: PatternGenerator = {
  name: 'row-color-wave',
  displayName: 'Row Color Wave',
  description: 'A grid whose cell colours roll along each row in a travelling rainbow band sampled from the palette',
  paramDefs,

  animatable: {
    defaultDurationMs: 5000,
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
    const waveTightness = getParam(options, paramDefs, 'waveTightness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(8, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const pLen = palette.length;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // One full palette traversal per loop.
    const travel = (loopPhase(options.timeSec, 5, 1) / (Math.PI * 2)) * pLen;

    for (let r = -2; r < rows - 2; r++) {
      const y = r * cell + oy;
      // Rows are slightly offset in phase so the wave reads as a diagonal sweep.
      const rowShift = r * 0.5;
      for (let c = -2; c < cols - 2; c++) {
        const x = c * cell + ox;
        // Continuous palette coordinate.
        const u = (c * waveTightness + rowShift + travel) % pLen;
        const uu = (u + pLen) % pLen;
        const lo = Math.floor(uu) % pLen;
        const hi = (lo + 1) % pLen;
        const frac = uu - Math.floor(uu);
        ctx.fillStyle = lerpColor(palette[lo], palette[hi], frac);
        ctx.fillRect(x, y, cell + 1, cell + 1);
      }
    }
  },
};
