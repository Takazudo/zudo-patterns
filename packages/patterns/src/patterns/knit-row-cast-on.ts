import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stitchCount',
    label: 'Stitches Per Row',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'castCycles',
    label: 'Cast-On Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * knit-row-cast-on — a field of stockinette knit "V" stitches building up the
 * fabric row by row, the way a knit grows on the needles. A casting front sweeps
 * upward: rows below the front are fully formed Vs at full colour, the active
 * row is bright (the loops just pulled through), and rows above are not yet knit.
 * The front wraps so the fabric perpetually casts on from the bottom.
 *
 * Motion: the casting front's vertical position advances an integer number of
 * full passes over the 4s loop, so the build wraps seamlessly (t=0 ≡ t=4s). The
 * stitch grid is static; rand only shuffles the palette. The cast-on is
 * time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — alternating stitch columns take two fgColors; the casting front lerps the active row toward bg
export const knitRowCastOn: PatternGenerator = {
  name: 'knit-row-cast-on',
  displayName: 'Knit Row Cast-On',
  description: 'Stockinette V stitches building up row by row as a casting front sweeps upward, the active row flashing bright like loops just pulled through on the needles',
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
    const stitchCount = Math.round(getParam(options, paramDefs, 'stitchCount'));
    const castCycles = Math.round(getParam(options, paramDefs, 'castCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the stitch column count and row count.
    const cols = Math.max(6, Math.round(stitchCount * granularity));
    const sw = width / cols;
    const rows = Math.max(6, Math.round(16 * granularity));
    const rh = height / rows;
    const sub = 5;

    const phase = loopPhase(options.timeSec, 4, castCycles);
    // Casting front in row units, sweeping bottom (high row) to top (low row).
    const front = (1 - (phase / (2 * Math.PI)) % 1) * (rows + 2);

    for (let r = 0; r < rows + 2; r++) {
      for (let c = 0; c < cols + 1; c++) {
        const colColor = palette[c % palette.length];
        // How "formed" is this row relative to the casting front?
        const dist = r - front;
        const formed = dist > 0 ? 1 : 0;
        const active = Math.max(0, 1 - Math.abs(dist) / 1.2);
        for (let sy = 0; sy < sub; sy++) {
          for (let sx = 0; sx < sub; sx++) {
            const fx = (sx + 0.5) / sub;
            const fy = (sy + 0.5) / sub;
            // Knit "V": two slanted legs meeting at the bottom of the stitch.
            const leg = Math.abs(Math.abs(fx - 0.5) * 2 - fy);
            const onV = leg < 0.42;
            const base = onV ? colColor : lerpColor(colColor, bg, 0.55);
            // Unformed rows above the front sit dark; the active row flashes bright.
            let lift = formed ? 0 : 0.7;
            lift = Math.min(1, lift - 0.6 * active * formed + 0.5 * active * (1 - formed));
            if (lift < 0) lift = 0.5 * active;
            ctx.fillStyle = lerpColor(base, bg, Math.max(0, Math.min(1, lift)));
            ctx.fillRect(
              c * sw + fx * sw - (sw / sub) / 2,
              r * rh + fy * rh - (rh / sub) / 2,
              sw / sub + 0.5,
              rh / sub + 0.5,
            );
          }
        }
      }
    }
  },
};
