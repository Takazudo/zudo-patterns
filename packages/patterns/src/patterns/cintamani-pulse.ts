import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Triad Columns',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * cintamani-pulse — the Ottoman "çintamani" motif: a triangle of three balls
 * above a pair of wavy tiger-stripe bands, an emblem of power. The three-ball
 * triads pulse outward in a heartbeat while the stripe pairs ripple beneath.
 *
 * Motion: triad radius breathes on `sin(phase)` and the wavy bands phase-shift
 * on the same single cycle, so the field resets at t=4s (seamless pulse).
 */
// scheme-mode: indexed — ball/stripe ink from fgColors, pulse lerped toward accent
export const cintamaniPulse: PatternGenerator = {
  name: 'cintamani-pulse',
  displayName: 'Çintamani Pulse',
  description: 'The Ottoman çintamani emblem of three balls over twin tiger-stripe bands, tiled across the field, the triads pulsing outward in a steady heartbeat while the wavy stripes ripple beneath',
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
        const ox = r % 2 === 0 ? 0 : cellW * 0.5;
        const cx = (c + 0.5) * cellW + ox;
        const cy = (r + 0.5) * cellH;
        const pulse = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.5);
        const ink = palette[(r + c) % palette.length];
        const accent = palette[(r + c + 1) % palette.length];
        const ballR = Math.min(cellW, cellH) * (0.1 + 0.04 * pulse);
        const spread = Math.min(cellW, cellH) * (0.16 + 0.05 * pulse);

        // Three balls in a triangle.
        ctx.fillStyle = lerpColor(lerpColor(ink, bg, 0.15), accent, pulse * 0.5);
        for (let b = 0; b < 3; b++) {
          const a = -Math.PI / 2 + (b / 3) * Math.PI * 2;
          const bxp = cx + Math.cos(a) * spread;
          const byp = cy + Math.sin(a) * spread - cellH * 0.12;
          ctx.beginPath();
          ctx.arc(bxp, byp, ballR, 0, Math.PI * 2);
          ctx.fill();
        }

        // Twin wavy tiger-stripe bands beneath the triad.
        ctx.strokeStyle = lerpColor(accent, bg, 0.2);
        ctx.lineWidth = Math.max(1, cellH * 0.04);
        ctx.lineCap = 'round';
        for (let s = 0; s < 2; s++) {
          const yBand = cy + cellH * (0.18 + s * 0.12);
          ctx.beginPath();
          const x0 = cx - cellW * 0.32;
          const x1 = cx + cellW * 0.32;
          const steps = 6;
          for (let k = 0; k <= steps; k++) {
            const u = k / steps;
            const xx = x0 + (x1 - x0) * u;
            const yy = yBand + Math.sin(u * Math.PI * 3 + phase + s) * cellH * 0.04;
            if (k === 0) ctx.moveTo(xx, yy);
            else ctx.lineTo(xx, yy);
          }
          ctx.stroke();
        }
      }
    }
  },
};
