import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandDivisions', label: 'Band Divisions', min: 2, max: 10, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'scrollTightness', label: 'Scroll Tightness', min: 1.5, max: 4, step: 0.1, defaultValue: 2.6 },
  { type: 'slider', key: 'offshoots', label: 'Offshoots', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 4, step: 0.25, defaultValue: 1.6, advanced: true },
  granularityParam(),
];

/**
 * Scroll rinceau — the undulating foliate scrollwork of Roman and Renaissance
 * ornament: a continuous wave stem that spirals into volute curls at each
 * crest, sprouting small leaf offshoots. A flowing vine-of-spirals border.
 */
// scheme-mode: semantic — bg + rinceau scrollwork from fg pool
export const scrollRinceau: PatternGenerator = {
  name: 'scroll-rinceau',
  displayName: 'Scroll Rinceau',
  description: 'Undulating foliate scrollwork spiralling into volute curls with leaf offshoots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandDivisions = getParam(options, paramDefs, 'bandDivisions');
    const scrollTightness = getParam(options, paramDefs, 'scrollTightness');
    const offshoots = Math.max(1, Math.round(getParam(options, paramDefs, 'offshoots')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const bandHeight = (Math.max(width, height) / bandDivisions) / granularity;
    const wavelength = bandHeight * 1.6;
    const rows = Math.ceil(height / bandHeight) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.5, lineWidth / granularity);

    for (let row = -2; row < rows; row++) {
      const cy = row * bandHeight + bandHeight / 2;
      const phase = rand() * Math.PI * 2; // unconditional
      if (cy < -bandHeight || cy > height + bandHeight) continue;

      const stemColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const leafColor = fgColors[((row + 2) % fgColors.length + fgColors.length) % fgColors.length];
      const amp = bandHeight * 0.32;

      // undulating stem
      ctx.strokeStyle = withAlpha(stemColor, 0.9);
      ctx.beginPath();
      for (let px = -wavelength; px <= width + wavelength; px += Math.max(2, wavelength / 24)) {
        const t = (px / wavelength) * Math.PI * 2 + phase;
        const py = cy + Math.sin(t) * amp;
        if (px <= -wavelength) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // volute curls at crests + leaf offshoots
      const curlR = bandHeight * 0.22;
      ctx.strokeStyle = stemColor;
      for (let k = -1; k * wavelength < width + wavelength; k++) {
        const crestX = (k + 0.25) * wavelength;
        const crestY = cy - amp;
        drawVolute(ctx, crestX, crestY, curlR, scrollTightness, 1);
        const troughX = (k + 0.75) * wavelength;
        const troughY = cy + amp;
        drawVolute(ctx, troughX, troughY, curlR, scrollTightness, -1);

        // leaf offshoots along the rising flank
        ctx.strokeStyle = leafColor;
        for (let o = 0; o < offshoots; o++) {
          const ox2 = crestX + (o + 1) * (wavelength / (offshoots + 1)) * 0.5;
          const oy2 = cy + Math.sin((ox2 / wavelength) * Math.PI * 2 + phase) * amp;
          const dir = o % 2 === 0 ? 1 : -1;
          ctx.beginPath();
          ctx.moveTo(ox2, oy2);
          ctx.quadraticCurveTo(ox2 + curlR, oy2 + dir * curlR * 1.2, ox2 + curlR * 1.4, oy2 + dir * curlR * 0.4);
          ctx.stroke();
        }
        ctx.strokeStyle = stemColor;
      }
    }
  },
};

/** Spiral volute curl wound `turns`-tight, dir = +1 above / −1 below. */
function drawVolute(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  turns: number,
  dir: number,
): void {
  const steps = 40;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = t * turns * Math.PI * 2;
    const r = radius * (1 - t * 0.85);
    const px = cx + Math.cos(a) * r;
    const py = cy + dir * Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
}
