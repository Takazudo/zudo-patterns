import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Stamp Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * adinkra-shimmer — a grid of adinkra-style cross/spoke stamps whose brightness
 * shimmers as a diagonal light band sweeps across the cloth, each stamp catching
 * the light as the wave passes over its row+column position.
 *
 * Motion: a traveling brightness wave `sin(phase − (r+c))` with single-cycle
 * phase, so the lit stamps at t=0 are lit again at t=4s (seamless shimmer).
 */
// scheme-mode: indexed — stamp ink colour from fgColors, lerped toward bg by shimmer
export const adinkraShimmer: PatternGenerator = {
  name: 'adinkra-shimmer',
  displayName: 'Adinkra Shimmer',
  description: 'A grid of adinkra spoke-and-cross stamps that catch a diagonal band of light sweeping across the cloth, each motif brightening then dimming as the shimmer wave passes over it',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / cols;
    // Granularity controls the number of stamp rows down the cloth.
    const rows = Math.max(3, Math.floor((height / cellW) * granularity));
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < cols + 4; c++) {
        if (c >= cols) break;
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const rad = Math.min(cellW, cellH) * 0.4;
        // Diagonal traveling shimmer: 0 = dim, 1 = fully lit.
        const lit = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.9);
        const ink = palette[(r * 2 + c) % palette.length];
        // Bright stamps lerp toward white-ish accent; dim ones toward bg.
        const lightAccent = palette[(r + c + 1) % palette.length];
        ctx.strokeStyle = lerpColor(lerpColor(ink, bg, 0.4), lightAccent, lit);
        ctx.lineWidth = Math.max(1, rad * (0.12 + 0.14 * lit));
        ctx.lineCap = 'round';
        // Eight-spoke adinkra glyph.
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad);
        }
        ctx.stroke();
        // Central node.
        ctx.fillStyle = lerpColor(ink, lightAccent, lit);
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
