import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadCount',
    label: 'Thread Count',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * weave-thread-hue-drift — a plain over/under weave where the colour assigned to
 * each interlacing thread continuously rotates through the foreground palette. As
 * the cycle drifts, every warp and weft crossing migrates from one palette hue to
 * the next, so the whole woven grid shimmers through the colourway like a
 * shot-silk fabric changing colour as it moves.
 *
 * Motion: the palette index offset advances an integer number of full palette
 * rotations over the 4s loop, so the colourway returns to its start at t=4s
 * (seamless). The weave layout is static; rand only shuffles the palette. The hue
 * drift is time-driven, never PRNG-driven.
 */
// scheme-mode: cycle — every thread crossing lerps continuously across the fgColors ring as the offset drifts
export const weaveThreadHueDrift: PatternGenerator = {
  name: 'weave-thread-hue-drift',
  displayName: 'Weave Thread Hue Drift',
  description: 'A plain over-under weave whose thread colours continuously rotate through the palette, so the woven grid shimmers from one hue to the next like shot silk changing colour as it moves',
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
    const threadCount = Math.round(getParam(options, paramDefs, 'threadCount'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const plen = palette.length;

    // Granularity scales the weave grid density.
    const cells = Math.max(6, Math.round(threadCount * granularity));
    const cw = width / cells;
    const ch = height / cells;

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    // Continuous palette offset (in units of palette entries) that drifts each loop.
    const drift = (phase / (2 * Math.PI)) * plen;

    for (let row = 0; row < cells + 2; row++) {
      for (let col = 0; col < cells + 2; col++) {
        // Plain weave over/under — warp-up cells read brighter than weft-up.
        const warpUp = (row + col) % 2 === 0;
        // Each crossing's colour walks the palette ring, plus the drifting offset.
        const t = (col * 0.5 + row * 0.5 + drift) % plen;
        const lo = Math.floor(t) % plen;
        const hi = (lo + 1) % plen;
        const frac = t - Math.floor(t);
        let c = lerpColor(palette[lo], palette[hi], frac);
        // Weft-up crossings sit slightly toward bg so the interlacing stays legible.
        if (!warpUp) c = lerpColor(c, bg, 0.3);
        ctx.fillStyle = c;
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
