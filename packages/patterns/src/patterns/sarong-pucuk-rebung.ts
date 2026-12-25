import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Horizontal Bands',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'teethPerBand',
    label: 'Shoots Per Band',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'nesting',
    label: 'Inner Triangle Rings',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Sarong Pucuk Rebung — Malay/Indonesian "bamboo-shoot" border: rows of
 * tall nested triangles (the pucuk rebung), alternating point-up / point-down
 * between bands, with concentric inner triangles echoing each shoot.
 */
// scheme-mode: semantic — triangle colors from fg pool
export const sarongPucukRebung: PatternGenerator = {
  name: 'sarong-pucuk-rebung',
  displayName: 'Sarong Pucuk Rebung',
  description: 'Bands of nested bamboo-shoot triangles, alternating direction',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandsP = getParam(options, paramDefs, 'bands');
    const teethPerBand = getParam(options, paramDefs, 'teethPerBand');
    const nesting = getParam(options, paramDefs, 'nesting');
    const granularity = getParam(options, paramDefs, 'granularity');

    const bands = Math.max(1, Math.round(bandsP / granularity));
    const bandH = height / bands;
    const teeth = Math.max(1, Math.round(teethPerBand / granularity));
    const tw = width / teeth;
    const rings = Math.max(1, Math.round(nesting));

    for (let b = -1; b <= bands; b++) {
      const y0 = b * bandH;
      const up = ((b % 2) + 2) % 2 === 0;
      const phase = rand(); // consumed unconditionally
      const baseColor = fgColors[((b) % fgColors.length + fgColors.length) % fgColors.length];

      // Band background stripe
      ctx.fillStyle = withAlpha(baseColor, 0.18);
      ctx.fillRect(0, y0, width, bandH);

      for (let t = -1; t <= teeth; t++) {
        const x0 = t * tw + (phase - 0.5) * 0; // no horizontal jitter, phase kept for stability
        const cxTip = x0 + tw / 2;
        if (cxTip < -tw || cxTip > width + tw) continue;

        for (let k = 0; k < rings; k++) {
          const inset = k / rings;
          const halfW = (tw / 2) * (1 - inset);
          const triH = bandH * (1 - inset);
          const color = fgColors[((b + k + 1) % fgColors.length + fgColors.length) % fgColors.length];
          ctx.fillStyle = withAlpha(color, k === 0 ? 0.9 : 0.85);
          ctx.beginPath();
          if (up) {
            ctx.moveTo(cxTip, y0 + (bandH - triH));
            ctx.lineTo(cxTip - halfW, y0 + bandH);
            ctx.lineTo(cxTip + halfW, y0 + bandH);
          } else {
            ctx.moveTo(cxTip, y0 + triH);
            ctx.lineTo(cxTip - halfW, y0);
            ctx.lineTo(cxTip + halfW, y0);
          }
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
