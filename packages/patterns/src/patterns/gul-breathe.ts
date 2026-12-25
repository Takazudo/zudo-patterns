import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Gul Columns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * gul-breathe — the "gül" (Turkmen tribal medallion), an octagonal stepped
 * emblem with a quartered interior, laid in a half-drop grid as on a Bukhara
 * rug. Each gül breathes — its concentric octagon rings expand and contract.
 *
 * Motion: ring scale on `sin(phase − cell)` (single cycle), so every medallion
 * returns to its rest size at t=4s (seamless breathing).
 */
// scheme-mode: indexed — octagon ink from fgColors, quarters lerped to accent
export const gulBreathe: PatternGenerator = {
  name: 'gul-breathe',
  displayName: 'Gül Breathe',
  description: 'Octagonal Turkmen gül medallions with quartered interiors laid in a half-drop rug grid, each emblem breathing as its concentric stepped rings expand and contract',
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
    const nCols = Math.max(2, Math.round(cols * granularity));
    const cellW = width / nCols;
    const nRows = Math.max(2, Math.round(height / cellW));
    const cellH = height / nRows;

    const phase = loopPhase(options.timeSec, 4, 1);

    const octagon = (cx: number, cy: number, rad: number) => {
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = Math.PI / 8 + (k / 8) * Math.PI * 2;
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    for (let r = 0; r < nRows; r++) {
      for (let c = -1; c <= nCols; c++) {
        const ox = r % 2 === 0 ? 0 : cellW * 0.5;
        const cx = (c + 0.5) * cellW + ox;
        const cy = (r + 0.5) * cellH;
        const breath = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.7);
        const base = Math.min(cellW, cellH) * 0.46;
        const ink = palette[(r + c + nCols) % palette.length];
        const accent = palette[(r + c + 1 + nCols) % palette.length];
        const accent2 = palette[(r + c + 2 + nCols) % palette.length];

        // Concentric stepped octagon rings.
        const r0 = base * (0.95 + 0.05 * breath);
        octagon(cx, cy, r0);
        ctx.fillStyle = lerpColor(ink, bg, 0.2);
        ctx.fill();
        octagon(cx, cy, r0 * (0.7 + 0.06 * breath));
        ctx.fillStyle = lerpColor(accent, bg, 0.15);
        ctx.fill();

        // Quartered interior.
        const qr = r0 * (0.5 + 0.06 * breath);
        for (let q = 0; q < 4; q++) {
          const a0 = (q / 4) * Math.PI * 2 + Math.PI / 4;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a0 - Math.PI / 4) * qr, cy + Math.sin(a0 - Math.PI / 4) * qr);
          ctx.lineTo(cx + Math.cos(a0) * qr, cy + Math.sin(a0) * qr);
          ctx.closePath();
          ctx.fillStyle = q % 2 === 0
            ? lerpColor(accent2, accent, breath)
            : lerpColor(ink, bg, 0.35);
          ctx.fill();
        }
      }
    }
  },
};
