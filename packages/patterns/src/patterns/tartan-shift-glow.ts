import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Sett Width',
    min: 0.06,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'glowCycles',
    label: 'Glow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * tartan-shift-glow — a tartan sett built from overlapping warp + weft colour
 * stripes (the crossings darken where both overlap, like real plaid), over which
 * a diagonal wave of glow travels, brightening the stripe intersections it
 * crosses so the plaid seems to twinkle along a moving diagonal.
 *
 * Motion: the diagonal glow offset advances an integer number of full traversals
 * over the 4s loop so the twinkle wraps seamlessly (t=0 ≡ t=4s). The sett layout
 * is static; rand only shuffles the palette. The glow offset is time-driven,
 * never PRNG-driven.
 */
// scheme-mode: indexed — stripes pick fgColors by band index; overlaps blend; the diagonal glow lerps toward bg
export const tartanShiftGlow: PatternGenerator = {
  name: 'tartan-shift-glow',
  displayName: 'Tartan Shift Glow',
  description: 'A tartan sett of overlapping warp and weft colour stripes where a diagonal wave of glow travels through, making the plaid intersections twinkle along a moving line',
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
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const glowCycles = Math.round(getParam(options, paramDefs, 'glowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the sample grid resolution.
    const cells = Math.max(8, Math.round(20 * granularity));
    const cw = width / cells;
    const ch = height / cells;
    // Stripe band size in cells.
    const bandCells = Math.max(1, Math.round(stripeWidth * cells));

    const phase = loopPhase(options.timeSec, 4, glowCycles);
    const glow = (phase / (2 * Math.PI)) % 1;
    const glowWidth = 0.22;

    for (let row = 0; row < cells + 4; row++) {
      const weftBand = Math.floor(row / bandCells);
      const weftColor = palette[weftBand % palette.length];
      for (let col = 0; col < cells + 4; col++) {
        const warpBand = Math.floor(col / bandCells);
        const warpColor = palette[warpBand % palette.length];
        // Overlap blend: warp over weft, both contributing (plaid crossing).
        let c = lerpColor(weftColor, warpColor, 0.5);
        // Diagonal travelling glow.
        const diag = ((col + row) / (cells * 2)) % 1;
        let d = Math.abs(diag - glow);
        d = Math.min(d, 1 - d);
        const g = Math.max(0, 1 - d / glowWidth);
        if (g > 0) c = lerpColor(c, bg, 0.7 * g * g);
        ctx.fillStyle = c;
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
