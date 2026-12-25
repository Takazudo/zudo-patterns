import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandDivisions', label: 'Band Divisions', min: 3, max: 14, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'curl', label: 'Scroll Curl', min: 0.4, max: 1.3, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 5, step: 0.25, defaultValue: 2, advanced: true },
  { type: 'toggle', key: 'eyes', label: 'Spiral Eyes', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Vitruvian running scroll — the continuous wave-scroll (Vitruvian wave) of
 * Roman friezes: a single undulating ribbon whose crests roll into tight
 * spiral curls, repeated as horizontal courses. Distinct from the simple
 * greek-wave meander — this is the curled-volute variant.
 */
// scheme-mode: semantic — bg + scroll ribbon from fg pool
export const vitruvianRunningScroll: PatternGenerator = {
  name: 'vitruvian-running-scroll',
  displayName: 'Vitruvian Running Scroll',
  description: 'Continuous wave-scroll ribbon rolling into spiral curls, in stacked courses',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandDivisions = getParam(options, paramDefs, 'bandDivisions');
    const curl = getParam(options, paramDefs, 'curl');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const eyes = getParam(options, paramDefs, 'eyes');

    const bandH = (Math.max(width, height) / bandDivisions) / granularity;
    const cell = bandH;
    const rows = Math.ceil(height / bandH) + 4;
    const cols = Math.ceil(width / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.5, lineWidth / granularity);

    for (let row = -2; row < rows; row++) {
      const yTop = row * bandH;
      const dir = rand() < 0.5 ? 1 : -1; // unconditional draw
      if (yTop < -bandH || yTop > height + bandH) continue;

      const ribbonColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const eyeColor = fgColors[((row + 4) % fgColors.length + fgColors.length) % fgColors.length];
      const midY = yTop + bandH * 0.5;
      const amp = bandH * 0.32;
      const curlR = bandH * 0.22 * curl;

      ctx.strokeStyle = ribbonColor;
      ctx.beginPath();
      for (let col = -2; col < cols; col++) {
        const cx = col * cell;
        const flip = (col % 2 === 0 ? 1 : -1) * dir;
        // undulating segment
        ctx.moveTo(cx, midY);
        ctx.quadraticCurveTo(cx + cell * 0.25, midY - flip * amp, cx + cell * 0.5, midY);
        // roll into a curl at the crest
        const curlCx = cx + cell * 0.5;
        const curlCy = midY + flip * amp * 0.2;
        for (let a = 0; a <= 12; a++) {
          const t = a / 12;
          const ang = flip * t * Math.PI * 1.6;
          const r = curlR * (1 - t * 0.7);
          ctx.lineTo(curlCx + Math.cos(ang) * r, curlCy + Math.sin(ang) * r * flip);
        }
        ctx.moveTo(cx + cell * 0.5, midY);
        ctx.quadraticCurveTo(cx + cell * 0.75, midY + flip * amp, cx + cell, midY);
      }
      ctx.stroke();

      if (eyes === 1) {
        ctx.fillStyle = withAlpha(eyeColor, 0.85);
        for (let col = -2; col < cols; col++) {
          const cx = col * cell;
          if (cx < -cell || cx > width + cell) continue;
          const flip = (col % 2 === 0 ? 1 : -1) * dir;
          const ex = cx + cell * 0.5;
          const ey = midY + flip * amp * 0.2;
          ctx.beginPath();
          ctx.arc(ex, ey, Math.max(1, curlR * 0.18), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
