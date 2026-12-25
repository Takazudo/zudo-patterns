import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * herringbone-drift — a herringbone twill of alternating diagonal thread bands
 * (the broken-zigzag weave) whose colour pattern drifts steadily along the bands'
 * diagonal axis: the zigzag stays put but its stripes slide, so the cloth looks
 * like it is being drawn endlessly in one diagonal direction.
 *
 * Motion: the per-band colour coordinate is its diagonal position plus a phase
 * that advances an integer number of full palette cycles over the 4s loop, so the
 * colour field is identical at t=0 and t=4s (seamless). The zigzag geometry is
 * static; rand only shuffles the palette. The drift is time-driven, never
 * PRNG-driven.
 */
// scheme-mode: indexed — diagonal bands interpolate continuously through the fgColors ring as they drift
export const herringboneDrift: PatternGenerator = {
  name: 'herringbone-drift',
  displayName: 'Herringbone Drift',
  description: 'A herringbone twill of broken diagonal thread bands whose stripe colours drift endlessly along the zigzag axis while the chevron geometry itself stays fixed',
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
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ringLen = palette.length;

    // Granularity scales the sample resolution and the herringbone band width.
    const cells = Math.max(10, Math.round(28 * granularity));
    const cw = width / cells;
    const ch = height / cells;
    // Width (in cells) of one herringbone column block before the chevron flips.
    const blockW = Math.max(2, Math.round(cells / 6));

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const drift = (phase / (2 * Math.PI)) * ringLen;

    for (let row = 0; row < cells + 4; row++) {
      for (let col = 0; col < cells + 4; col++) {
        // Herringbone: diagonal direction flips every blockW columns.
        const block = Math.floor(col / blockW);
        const dir = block % 2 === 0 ? 1 : -1;
        // Diagonal coordinate along the band, drifting over time.
        const diag = (row + dir * (col % blockW)) * 0.5;
        const u = diag + drift;
        const lo = ((Math.floor(u) % ringLen) + ringLen) % ringLen;
        const frac = u - Math.floor(u);
        // Slight darkening at the block seams to read the chevron break.
        const seam = (col % blockW) === 0 ? 0.25 : 0;
        const c = lerpColor(
          lerpColor(palette[lo], palette[(lo + 1) % ringLen], frac),
          bg,
          seam,
        );
        ctx.fillStyle = c;
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
