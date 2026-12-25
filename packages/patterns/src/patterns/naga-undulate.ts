import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'serpents',
    label: 'Serpents',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * naga-undulate — rows of *naga* serpents (the sacred snake of Hindu/Buddhist
 * and Southeast Asian temple art) gliding horizontally, their bodies
 * undulating in a traveling sine while overlapping diamond scales glint along
 * each length.
 *
 * Motion: each serpent's body wave scrolls by `phase` (one wavelength per loop)
 * and the scale glint travels with it; both seamless over the 4s loop.
 */
// scheme-mode: indexed — serpent body from fgColors, scale glint toward accent
export const nagaUndulate: PatternGenerator = {
  name: 'naga-undulate',
  displayName: 'Naga Undulate',
  description: 'Rows of sacred naga serpents gliding across the cloth, their bodies undulating in a traveling wave while overlapping diamond scales glint down each length',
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
    const serpents = Math.round(getParam(options, paramDefs, 'serpents'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const effRows = Math.max(2, Math.round(serpents * granularity));
    const rowH = height / effRows;
    const amp = rowH * 0.3;
    const wavelen = width / 1.5;
    const bodyR = rowH * 0.3;
    const phase = loopPhase(options.timeSec, 4, 1);
    const step = Math.max(3, width / 40);

    for (let r = 0; r < effRows; r++) {
      const baseY = (r + 0.5) * rowH;
      const dir = r % 2 ? -1 : 1;
      const body = palette[r % palette.length];
      const accent = palette[(r + 1) % palette.length];

      // Body as a thick undulating stroke.
      ctx.strokeStyle = lerpColor(body, bg, 0.15);
      ctx.lineWidth = bodyR * 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let x = -step; x <= width + step; x += step) {
        const y = baseY + amp * Math.sin((x / wavelen) * Math.PI * 2 + dir * phase);
        if (x <= 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Diamond scales glinting along the spine.
      const scaleStep = step * 1.2;
      for (let x = 0; x <= width; x += scaleStep) {
        const y = baseY + amp * Math.sin((x / wavelen) * Math.PI * 2 + dir * phase);
        const glint = 0.5 + 0.5 * Math.sin((x / wavelen) * Math.PI * 2 - phase * 2);
        const s = bodyR * 0.6;
        ctx.fillStyle = lerpColor(lerpColor(accent, bg, 0.2), '#ffffff', glint * 0.4);
        ctx.beginPath();
        ctx.moveTo(x, y - s);
        ctx.lineTo(x + s, y);
        ctx.lineTo(x, y + s);
        ctx.lineTo(x - s, y);
        ctx.closePath();
        ctx.fill();
      }

      // Serpent head at the leading edge.
      const headX = dir > 0 ? width - 2 : 2;
      const headY = baseY + amp * Math.sin((headX / wavelen) * Math.PI * 2 + dir * phase);
      ctx.fillStyle = lerpColor(body, accent, 0.4);
      ctx.beginPath();
      ctx.ellipse(headX, headY, bodyR * 1.3, bodyR, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
