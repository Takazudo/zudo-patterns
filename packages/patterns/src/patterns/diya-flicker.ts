import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Lamp Columns',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * diya-flicker — rows of lit diya oil lamps as arranged for Diwali, each clay
 * lamp topped by a teardrop flame that flickers and a soft halo of glow that
 * pulses, the flames out of phase so the whole rangoli of lamps twinkles.
 *
 * Motion: each flame's height + glow flickers with a multi-harmonic `sin` of
 * `phase` offset per lamp; all harmonics are integer cycles so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — lamp body from fgColors, flame/glow toward warm accent
export const diyaFlicker: PatternGenerator = {
  name: 'diya-flicker',
  displayName: 'Diya Flicker',
  description: 'Rows of lit Diwali diya oil lamps, each clay lamp crowned by a teardrop flame that flickers and a halo that pulses, the flames twinkling out of phase',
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
    const cellW = width / cols;
    const rows = Math.max(2, Math.round((height / cellW) * granularity));
    const cellH = height / rows;
    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.65) * cellH;
        const lampW = cellW * 0.5;
        const lampH = cellH * 0.22;
        const clay = palette[(r * cols + c) % palette.length];
        const flameCol = palette[(r * cols + c + 1) % palette.length];

        // Per-lamp flicker — three integer-cycle harmonics, offset per lamp.
        const seed = (r * cols + c) * 1.7;
        const flick =
          0.5 +
          0.28 * Math.sin(phase + seed) +
          0.14 * Math.sin(phase * 2 + seed * 1.3) +
          0.08 * Math.sin(phase * 3 + seed * 0.7);

        // Glow halo.
        const glowR = lampW * (0.9 + 0.5 * flick);
        ctx.fillStyle = lerpColor(bg, flameCol, 0.18 + 0.18 * flick);
        ctx.beginPath();
        ctx.arc(cx, cy - lampH, glowR, 0, Math.PI * 2);
        ctx.fill();

        // Clay lamp body — shallow bowl.
        ctx.fillStyle = lerpColor(clay, bg, 0.1);
        ctx.beginPath();
        ctx.ellipse(cx, cy, lampW, lampH, 0, 0, Math.PI, false);
        ctx.fill();

        // Teardrop flame, height flickers.
        const flameH = lampH * (1.6 + 1.4 * flick);
        ctx.fillStyle = lerpColor(flameCol, '#ffffff', 0.25 * flick);
        ctx.beginPath();
        ctx.moveTo(cx, cy - lampH - flameH);
        ctx.quadraticCurveTo(cx + lampW * 0.32, cy - lampH - flameH * 0.3, cx, cy - lampH);
        ctx.quadraticCurveTo(cx - lampW * 0.32, cy - lampH - flameH * 0.3, cx, cy - lampH - flameH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
