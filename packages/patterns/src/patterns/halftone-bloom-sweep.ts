import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Dot Spacing',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Bloom Band Width',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * halftone-bloom-sweep — a halftone dot screen across which a diagonal "dot-gain"
 * bloom band travels: dots inside the moving band fatten toward full ink coverage
 * (over-inked press swell), then thin back to their base size as the band passes.
 *
 * Motion: a Gaussian-ish band centred on `pos` sweeps along the screen's diagonal;
 * `pos` advances an integer number of cycles over 4s so the band re-enters seamlessly.
 * The band starts mid-canvas (phase offset) so t=0 is already mid-motion, not blank.
 */
// scheme-mode: indexed — dots cycle through fgColors row by row
export const halftoneBloomSweep: PatternGenerator = {
  name: 'halftone-bloom-sweep',
  displayName: 'Halftone Bloom Sweep',
  description: 'A halftone screen swept by a diagonal band of dot-gain where ink dots fatten toward full coverage then thin again as the over-inked wave rolls past',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(4, getParam(options, paramDefs, 'dotSpacing') / granularity);
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));

    // Phase offset of 0.5 places the bloom band at canvas centre at t=0 (mid-motion).
    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const pos = (phase / (Math.PI * 2) + 0.5) % 1;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const baseR = spacing * 0.32;
    const diag = width + height;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = gx * spacing + spacing / 2;
        const cy = gy * spacing + spacing / 2;
        // Diagonal coordinate normalised to [0,1] along the sweep axis.
        const u = (cx + cy) / diag;
        let d = Math.abs(u - pos);
        d = Math.min(d, 1 - d); // wrap so the band is seamless across the loop
        const bloom = Math.exp(-(d * d) / (2 * bandWidth * bandWidth));
        const r = baseR * (1 + 0.85 * bloom);
        ctx.fillStyle = palette[gy % palette.length];
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.2, r), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
