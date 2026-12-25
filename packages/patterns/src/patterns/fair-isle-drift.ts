import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Pattern Bands',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'motifs',
    label: 'Motifs per Band',
    min: 6,
    max: 18,
    step: 1,
    defaultValue: 11,
  },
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

// Fair Isle motif rows — each is a small repeating bitmap (5 wide) of diamonds,
// crosses, and dots typical of Shetland Fair Isle colourwork bands.
const MOTIF_ROWS: number[][] = [
  [0, 1, 0, 1, 0],
  [1, 0, 1, 0, 1],
  [0, 0, 1, 0, 0],
  [1, 1, 0, 1, 1],
  [0, 1, 1, 1, 0],
];

/**
 * fair-isle-drift — stacked Fair Isle colourwork bands of small knit motifs
 * (diamonds, crosses, dots) where each band slowly drifts horizontally, adjacent
 * bands sliding in opposite directions like rows of stitches scrolling past.
 *
 * Motion: a phase offsets each band's horizontal motif position; alternating
 * bands drift in opposite directions, so the field is mid-drift at t=0 and never
 * self-maps at the t=2 half-loop. Integer driftCycles over 4s make the drift
 * wrap seamlessly (motif period aligns with the loop).
 */
// scheme-mode: indexed — each band picks two fgColors (motif + ground accents)
export const fairIsleDrift: PatternGenerator = {
  name: 'fair-isle-drift',
  displayName: 'Fair Isle Drift',
  description: 'Stacked Fair Isle colourwork bands of knit diamonds and crosses that drift horizontally in alternating directions like rows of stitches scrolling past',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const motifs = Math.round(getParam(options, paramDefs, 'motifs'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const effBands = Math.max(1, Math.round(bands * granularity));
    const bandH = height / effBands;
    const cell = width / motifs / 5;
    const period = motifs * 5; // motif columns that tile across the width

    for (let b = -1; b <= effBands; b++) {
      const by = b * bandH;
      const row = MOTIF_ROWS[((b % MOTIF_ROWS.length) + MOTIF_ROWS.length) % MOTIF_ROWS.length];
      const color = palette[((b % palette.length) + palette.length) % palette.length];
      const accent = palette[(((b + 3) % palette.length) + palette.length) % palette.length];
      // Drift in motif-column units; alternate direction per band. The drift wraps
      // every `period` columns so it loops seamlessly with integer driftCycles.
      const dir = b % 2 === 0 ? 1 : -1;
      const shift = (dir * phase * period) / (Math.PI * 2);
      const cols = Math.ceil(width / cell) + 6;
      for (let cc = -3; cc < cols; cc++) {
        const motifCol = ((Math.round(cc - shift) % period) + period) % period;
        const bit = row[motifCol % 5];
        if (!bit) continue;
        const x = cc * cell;
        // Tall band -> fill multiple stitch rows for a knit-block look.
        const stitchRows = Math.max(1, Math.floor(bandH / cell));
        for (let sr = 0; sr < stitchRows; sr++) {
          const useAccent = (motifCol + sr) % 3 === 0;
          ctx.fillStyle = withAlpha(useAccent ? accent : color, 0.9);
          ctx.fillRect(x, by + sr * cell, cell + 0.5, cell + 0.5);
        }
      }
    }
  },
};
