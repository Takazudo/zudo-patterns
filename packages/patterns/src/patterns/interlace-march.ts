import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'strands',
    label: 'Strand Density',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * interlace-march — a basket-weave lattice of horizontal and vertical strands
 * whose over-under order marches across the grid, so the checkerboard of
 * crossings appears to ripple like a woven mat being pulled taut.
 *
 * Motion: at each crossing, which strand lies on top is decided by a phase that
 * advances with the march, flipping crossings in a traveling wavefront.
 * Integer marchCycles over 4s give a seamless loop.
 */
// scheme-mode: indexed — horizontal and vertical strands take separate fgColors
export const interlaceMarch: PatternGenerator = {
  name: 'interlace-march',
  displayName: 'Interlace March',
  description: 'A basket-weave lattice of crossing strands whose over-under order marches across the grid in a traveling wavefront, rippling like a woven mat',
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
    const strands = Math.round(getParam(options, paramDefs, 'strands'));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const cell = Math.max(width, height) / Math.max(1, strands * granularity);
    const hStrand = fgColors[0] ?? bg;
    const vStrand = fgColors[1 % fgColors.length] ?? hStrand;

    const band = cell * 0.42;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const drawTile = (x: number, y: number, vertOnTop: boolean) => {
      const hc = withAlpha(hStrand, vertOnTop ? 0.55 : 1);
      const vc = withAlpha(vStrand, vertOnTop ? 1 : 0.55);
      if (vertOnTop) {
        ctx.fillStyle = hc;
        ctx.fillRect(x, y + (cell - band) / 2, cell, band);
        ctx.fillStyle = vc;
        ctx.fillRect(x + (cell - band) / 2, y, band, cell);
      } else {
        ctx.fillStyle = vc;
        ctx.fillRect(x + (cell - band) / 2, y, band, cell);
        ctx.fillStyle = hc;
        ctx.fillRect(x, y + (cell - band) / 2, cell, band);
      }
    };

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Traveling wavefront flips the over-under parity across the grid.
        const vertOnTop = Math.sin(phase + (c + r) * 0.8) > 0
          ? (c + r) % 2 === 0
          : (c + r) % 2 !== 0;
        drawTile(c * cell, r * cell, vertOnTop);
      }
    }
  },
};
