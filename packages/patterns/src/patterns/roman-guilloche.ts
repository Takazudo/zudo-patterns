import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
];

// scheme-mode: minimal-2
export const romanGuilloche: PatternGenerator = {
  name: 'roman-guilloche',
  displayName: 'Roman Guilloche Border',
  description:
    'Twin ribbons twisting around a row of eyelets in the classic Roman guilloche, the interlaced cords leaving circular voids like a carved cornice molding.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));

    // For minimal-2: bg + first fg color
    const inkColor = fgColors[0];

    // Period of each guilloche eye
    const period = Math.max(16, (Math.max(width, height) / (3 * bandCount)) / granularity);
    const bandH = Math.max(12, period * 0.8);
    const totalBands = Math.ceil(height / bandH) + 4;

    const { oy } = centeredGridOrigin(width, height, bandH);

    ctx.strokeStyle = inkColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let band = -2; band < totalBands; band++) {
      const baseY = band * bandH + bandH / 2 + oy;

      if (baseY < -bandH * 2 || baseY > height + bandH * 2) continue;

      const amplitude = bandH * 0.3;
      const eyeR = Math.max(2, amplitude * 0.55);
      const numEyes = Math.ceil(width / period) + 4;

      ctx.lineWidth = Math.max(1, bandH * 0.06);

      // Draw two sine-wave bands (the two ribbons)
      for (let ribbon = 0; ribbon < 2; ribbon++) {
        const phaseOff = ribbon * Math.PI; // 180 degrees apart
        const steps = Math.ceil(width / 3) + 20;
        const dx = (width + period * 4) / steps;

        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const x = -period * 2 + i * dx;
          const t = (x / period) * Math.PI * 2;
          const y = baseY + Math.sin(t + phaseOff) * amplitude;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Draw circular eyelets at crossings (where the ribbons meet)
      for (let eye = -2; eye < numEyes; eye++) {
        const ex = eye * period + period / 2;
        if (ex < -period * 2 || ex > width + period * 2) continue;

        // Eyelets appear at the mid-points of the twisted cords
        ctx.beginPath();
        ctx.arc(ex, baseY, eyeR, 0, Math.PI * 2);
        ctx.stroke();

        // Inner dot of eyelet (filled void)
        const innerR = Math.max(1, eyeR * 0.45);
        ctx.beginPath();
        ctx.arc(ex, baseY, innerR, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.strokeStyle = inkColor;
        ctx.stroke();
      }

      // Bounding ruled lines above and below the band
      ctx.lineWidth = Math.max(1, bandH * 0.04);
      ctx.beginPath();
      ctx.moveTo(-period, baseY - bandH * 0.48);
      ctx.lineTo(width + period, baseY - bandH * 0.48);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-period, baseY + bandH * 0.48);
      ctx.lineTo(width + period, baseY + bandH * 0.48);
      ctx.stroke();

      ctx.lineWidth = Math.max(1, bandH * 0.06);
    }
  },
};
