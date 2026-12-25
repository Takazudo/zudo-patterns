import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'twillStep',
    label: 'Twill Step',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * twill-diagonal-march — the classic twill weave (each warp end stepped one cell
 * along its neighbour, producing the characteristic 45° wales of denim and
 * gabardine). The diagonal ridge lines march steadily down-and-right as the
 * over/under offset advances, the way twill wales appear to crawl when you tilt
 * the cloth under light.
 *
 * Motion: the diagonal step offset advances an integer number of full cells over
 * the 4s loop, so the wale pattern lands back on itself at t=4s (seamless). The
 * weave grid is static; rand only shuffles the palette. The march is time-driven,
 * never PRNG-driven.
 */
// scheme-mode: indexed — warp-up vs weft-up cells take two fgColors; the marching ridge lerps toward bg
export const twillDiagonalMarch: PatternGenerator = {
  name: 'twill-diagonal-march',
  displayName: 'Twill Diagonal March',
  description: 'The 45-degree wales of a twill weave like denim, with the diagonal ridge lines marching steadily down and across as the over-under offset advances',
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
    const twillStep = Math.round(getParam(options, paramDefs, 'twillStep'));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const warpUp = palette[0];
    const weftUp = palette[1 % palette.length];

    // Granularity scales the cell count of the weave grid.
    const cells = Math.max(8, Math.round(20 * granularity));
    const cw = width / cells;
    const ch = height / cells;
    // Weave repeat: a 4-end twill (warp floats over a run, then under).
    const repeat = 4;

    // The march advances the diagonal offset by `cells` integer cells per cycle.
    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const marchOffset = (phase / (2 * Math.PI)) * cells;

    for (let row = 0; row < cells + 4; row++) {
      for (let col = 0; col < cells + 4; col++) {
        // Twill diagonal: warp end is "up" when its position within the stepped
        // repeat falls in the float run. Stepping by twillStep per row tilts the
        // float run into the signature diagonal wale.
        const diag = col - row * twillStep - marchOffset;
        const within = ((diag % repeat) + repeat) % repeat;
        const warpFloat = within < repeat / 2;
        const base = warpFloat ? warpUp : weftUp;
        // Brighten the leading edge of each wale so the ridge reads as a crawling highlight.
        const edge = 0.5 + 0.5 * Math.cos((within / repeat) * Math.PI * 2);
        ctx.fillStyle = lerpColor(base, bg, 0.3 * edge);
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
