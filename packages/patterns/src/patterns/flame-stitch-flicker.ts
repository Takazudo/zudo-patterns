import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flameHeight',
    label: 'Flame Height',
    min: 8,
    max: 30,
    step: 1,
    defaultValue: 18,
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
 * flame-stitch-flicker — a Bargello flame-stitch field of tall zigzag spires
 * whose tip heights flicker as a luminous band sweeps VERTICALLY up the field,
 * brightening whole rows of spires as it passes, like heat rising through cloth.
 *
 * Motion: a moving gaussian band (centered on a loop-phase-driven y) scales spire
 * height and brightness per row; the band wraps top-to-bottom an integer number of
 * times over 4s (seamless). Distinct from flame-zigzag-flicker (per-COLUMN
 * independent brightness) by sweeping a coherent band ALONG ROWS instead.
 */
// scheme-mode: monochrome-blend — cool flame base brightened toward a hot tip tint
export const flameStitchFlicker: PatternGenerator = {
  name: 'flame-stitch-flicker',
  displayName: 'Flame Stitch Flicker',
  description: 'A Bargello flame-stitch field where a band of heat sweeps upward, brightening and lengthening each row of spires as it rises',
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
    const flameHeight = getParam(options, paramDefs, 'flameHeight');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const base = palette[0];
    const hot = palette[1 % palette.length];

    // Granularity scales spire width: higher = narrower, more flame spires.
    const colWidth = Math.max(6, Math.round(24 / granularity));
    const cols = Math.ceil(width / colWidth) + 4;
    const rowPitch = flameHeight + 6;
    const rows = Math.ceil(height / rowPitch) + 4;

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    // Sweep band center travels upward through the canvas height each cycle.
    const bandY = height - ((phase / (2 * Math.PI)) % 1) * height;
    const bandSigma = height * 0.22;

    for (let r = -2; r < rows; r++) {
      const y = r * rowPitch;
      // Distance of this row from the sweeping heat band (wrapped on height).
      let dy = y - bandY;
      dy -= Math.round(dy / height) * height;
      const heat = Math.exp(-(dy * dy) / (2 * bandSigma * bandSigma));
      const amp = flameHeight * (0.55 + 0.45 * heat);
      ctx.fillStyle = lerpColor(base, hot, 0.2 + 0.8 * heat);
      ctx.beginPath();
      for (let c = -2; c < cols; c++) {
        const x = c * colWidth;
        // Flame-stitch spire: a tall pointed tooth (up tip + down valley).
        ctx.moveTo(x, y);
        ctx.lineTo(x + colWidth / 2, y - amp);
        ctx.lineTo(x + colWidth, y);
        ctx.lineTo(x + colWidth / 2, y + amp * 0.4);
        ctx.closePath();
      }
      ctx.fill();
    }
  },
};
