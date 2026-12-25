import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Tulip Columns',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * iznik-tulip-sway — rows of the iconic Ottoman/İznik "lale" (tulip): a slim
 * pointed cup on a stem, drawn in cobalt-and-tomato tile colours. The tulips
 * sway in a gentle breeze, each row lagging the one above like a wave of wind.
 *
 * Motion: per-stem bend angle on `sin(phase − row)` (single cycle), so the
 * whole bed returns to upright at t=4s (seamless sway).
 */
// scheme-mode: indexed — cup/stem ink from fgColors, bloom lerped to a light accent
export const iznikTulipSway: PatternGenerator = {
  name: 'iznik-tulip-sway',
  displayName: 'İznik Tulip Sway',
  description: 'Rows of pointed Ottoman İznik tulips on slender stems that sway together in a passing breeze, each row lagging the one above so the wind ripples down the tile bed',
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

    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        // Offset alternate rows for a half-drop tile layout.
        const ox = r % 2 === 0 ? 0 : cellW * 0.5;
        const baseX = (c + 0.5) * cellW + ox;
        const baseY = (r + 1) * cellH;
        const bend = Math.sin(phase - r * 0.8) * cellW * 0.22;
        const cupH = cellH * 0.5;
        const stemTopX = baseX + bend;
        const stemTopY = baseY - cupH;

        const stemInk = palette[(r + c) % palette.length];
        const cupInk = palette[(r + c + 1) % palette.length];
        const accent = palette[(r + c + 2) % palette.length];
        const sway = 0.5 + 0.5 * Math.sin(phase - r * 0.8);

        // Stem.
        ctx.strokeStyle = lerpColor(stemInk, bg, 0.3);
        ctx.lineWidth = Math.max(1, cellW * 0.06);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(baseX, baseY);
        ctx.quadraticCurveTo(baseX + bend * 0.5, baseY - cupH * 0.6, stemTopX, stemTopY);
        ctx.stroke();

        // Pointed tulip cup: three lobes meeting at a tip.
        const w = cellW * 0.34;
        const tipY = stemTopY - cupH;
        ctx.fillStyle = lerpColor(cupInk, accent, sway * 0.5);
        ctx.beginPath();
        ctx.moveTo(stemTopX, stemTopY);
        ctx.lineTo(stemTopX - w, stemTopY - cupH * 0.55);
        ctx.quadraticCurveTo(stemTopX - w * 0.4, tipY, stemTopX, stemTopY - cupH * 0.85);
        ctx.quadraticCurveTo(stemTopX + w * 0.4, tipY, stemTopX + w, stemTopY - cupH * 0.55);
        ctx.closePath();
        ctx.fill();
        // Central petal highlight.
        ctx.fillStyle = lerpColor(accent, bg, 0.3 - 0.3 * sway);
        ctx.beginPath();
        ctx.moveTo(stemTopX, stemTopY - cupH * 0.1);
        ctx.lineTo(stemTopX - w * 0.28, stemTopY - cupH * 0.5);
        ctx.lineTo(stemTopX, tipY + cupH * 0.18);
        ctx.lineTo(stemTopX + w * 0.28, stemTopY - cupH * 0.5);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
