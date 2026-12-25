import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Arch Columns',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * qajar-arch-glow — a colonnade of pointed Qajar/Persian "mihrab" arches stacked
 * as a tiled arcade, each cusped niche outlined in concentric bands. A warm glow
 * rises and falls inside the niches like lamplight through stained tilework.
 *
 * Motion: a vertical glow sweep `cos(phase − column)` (single cycle) brightening
 * the niche interiors, so the arcade resets at t=4s (seamless lamplight).
 */
// scheme-mode: indexed — arch band ink from fgColors, niche glow lerped to accent
export const qajarArchGlow: PatternGenerator = {
  name: 'qajar-arch-glow',
  displayName: 'Qajar Arch Glow',
  description: 'A tiled arcade of cusped pointed Qajar mihrab arches outlined in concentric bands, a warm lamplight glow rising and falling inside each niche as it travels along the colonnade',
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
    const nRows = Math.max(2, Math.round(height / (cellW * 1.5)));
    const cellH = height / nRows;

    const phase = loopPhase(options.timeSec, 4, 1);

    const drawArch = (x0: number, y0: number, w: number, h: number, scale: number, fill: string) => {
      const cx = x0 + w / 2;
      const springY = y0 + h * 0.45;
      const apexY = y0 + h * (0.5 - 0.45 * scale);
      const half = (w / 2) * scale;
      ctx.beginPath();
      ctx.moveTo(cx - half, y0 + h);
      ctx.lineTo(cx - half, springY);
      // Pointed cusped arch: two arcs meeting at an apex.
      ctx.quadraticCurveTo(cx - half, apexY + (springY - apexY) * 0.2, cx, apexY);
      ctx.quadraticCurveTo(cx + half, apexY + (springY - apexY) * 0.2, cx + half, springY);
      ctx.lineTo(cx + half, y0 + h);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };

    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        const x0 = c * cellW;
        const y0 = r * cellH;
        const glow = 0.5 + 0.5 * Math.cos(phase - c * 1.1 - r * 0.4);
        const ink = palette[(r + c) % palette.length];
        const accent = palette[(r + c + 1) % palette.length];
        const accent2 = palette[(r + c + 2) % palette.length];

        // Concentric arch bands, outermost to innermost.
        drawArch(x0, y0, cellW, cellH, 1.0, lerpColor(ink, bg, 0.25));
        drawArch(x0, y0, cellW, cellH, 0.82, lerpColor(accent, bg, 0.2));
        // Glowing niche interior.
        drawArch(
          x0,
          y0,
          cellW,
          cellH,
          0.62,
          lerpColor(lerpColor(accent2, bg, 0.3), accent, glow),
        );
        // Inner lamp dot.
        const cx = x0 + cellW / 2;
        const cy = y0 + cellH * 0.42;
        ctx.fillStyle = lerpColor(accent2, accent, glow);
        ctx.beginPath();
        ctx.arc(cx, cy, cellW * (0.04 + 0.05 * glow), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
