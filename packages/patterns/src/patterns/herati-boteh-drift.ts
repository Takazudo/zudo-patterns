import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Boteh Columns',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * herati-boteh-drift — the "boteh" (paisley) teardrop with its hooked tip, the
 * core motif of Herati Persian field designs, set in alternating-facing rows.
 * The whole field drifts sideways and the boteh hooks curl in a slow current.
 *
 * Motion: a horizontal drift `phase` wrapped per cell plus a hook-curl
 * `sin(phase)`, single cycle, so the field reseats at t=4s (seamless drift).
 */
// scheme-mode: indexed — boteh ink from fgColors, inner fill lerped to accent
export const heratiBotehDrift: PatternGenerator = {
  name: 'herati-boteh-drift',
  displayName: 'Herati Boteh Drift',
  description: 'Rows of hooked Persian boteh paisley teardrops facing alternate directions, the field drifting sideways on a slow current while each curled tip sways back and forth',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const nCols = Math.max(3, Math.round(cols * granularity));
    const cellW = width / nCols;
    const nRows = Math.max(3, Math.round(height / cellW));
    const cellH = height / nRows;

    const phase = loopPhase(options.timeSec, 4, 1);
    // Seamless horizontal drift: one full cell over the loop.
    const drift = (phase / (Math.PI * 2)) * cellW;
    const curl = Math.sin(phase);

    for (let r = 0; r < nRows; r++) {
      for (let c = -1; c <= nCols; c++) {
        let cxp = (c + 0.5) * cellW + drift;
        // Wrap horizontally so drift is seamless.
        cxp = ((cxp % width) + width) % width;
        const cyp = (r + 0.5) * cellH;
        const faceLeft = r % 2 === 0;
        const dir = faceLeft ? -1 : 1;
        const h = cellH * 0.42;
        const w = cellW * 0.3;
        const ink = palette[(r + c + nCols) % palette.length];
        const accent = palette[(r + c + 1 + nCols) % palette.length];

        ctx.save();
        ctx.translate(cxp, cyp);
        ctx.scale(dir, 1);

        // Boteh body: bulbous base curving up to a hooked tip.
        const hook = curl * w * 0.6;
        ctx.beginPath();
        ctx.moveTo(0, h * 0.6);
        ctx.quadraticCurveTo(-w, h * 0.4, -w * 0.6, -h * 0.1);
        ctx.quadraticCurveTo(-w * 0.2, -h * 0.6, hook, -h * 0.7);
        ctx.quadraticCurveTo(w * 0.6 + hook, -h * 0.5, w * 0.5, h * 0.0);
        ctx.quadraticCurveTo(w * 0.4, h * 0.45, 0, h * 0.6);
        ctx.closePath();
        ctx.fillStyle = lerpColor(ink, bg, 0.18);
        ctx.fill();

        // Inner paisley fill.
        ctx.beginPath();
        ctx.moveTo(0, h * 0.4);
        ctx.quadraticCurveTo(-w * 0.55, h * 0.2, -w * 0.3, -h * 0.05);
        ctx.quadraticCurveTo(-w * 0.05, -h * 0.4, hook * 0.7, -h * 0.5);
        ctx.quadraticCurveTo(w * 0.3 + hook * 0.7, -h * 0.3, w * 0.28, h * 0.05);
        ctx.quadraticCurveTo(w * 0.2, h * 0.32, 0, h * 0.4);
        ctx.closePath();
        ctx.fillStyle = lerpColor(accent, bg, 0.35 - 0.25 * (0.5 + 0.5 * curl));
        ctx.fill();

        ctx.restore();
      }
    }
  },
};
