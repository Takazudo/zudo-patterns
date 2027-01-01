import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rimBulge', label: 'Rim bulge', min: 3, max: 12, step: 0.5, defaultValue: 8 },
  { type: 'slider', key: 'dotPitch', label: 'Dot pitch', min: 5, max: 12, step: 0.5, defaultValue: 7.5 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const letterpressSqueeze: PatternGenerator = {
  name: 'letterpress-squeeze',
  displayName: 'Letterpress Squeeze',
  description: 'Blind impressions of fluted dies push ink into a scalloped rim. Tight trains of halftone dots spray out along the radii where the pressure was greatest.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rimBulge = getParam(options, paramDefs, 'rimBulge');
    const dotPitch = getParam(options, paramDefs, 'dotPitch');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(50, Math.min(width, height) * 0.32 / granularity);
    const halfW = width * 50 / unit, halfH = height * 50 / unit;
    const pigment = contrastingColor(bg, fgColors, 20);
    const ink = contrastRatio(bg, pigment) < 2.5 ? contrastingColor(bg, ['#000000', '#ffffff'], 20) : pigment;
    const paint = (i: number) => {
      const color = fgColors[wrapIndex(i, fgColors.length)];
      return contrastRatio(bg, color) < 1.45 ? lerpColor(color, ink, 0.52) : color;
    };
    const layout = forkRand(rand), place = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit / 100, unit / 100);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const xShift = layout() * 90, yShift = layout() * 80;
    const tau = Math.PI * 2;
    const line = Math.max(1.25, 68 / unit);
    for (let row = Math.floor((-halfH - yShift - 60) / 92); row * 92 + yShift < halfH + 60; row++) {
      const start = xShift + (row % 2) * 54;
      for (let col = Math.floor((-halfW - start - 66) / 106); col * 106 + start < halfW + 66; col++) {
        const r = place(col, row);
        const lobes = 3 + Math.floor(r() * 6);
        const cut = 2 + r() * 3;
        const pigment = paint(Math.floor(r() * fgColors.length));
        const dye = lerpColor(pigment, ink, 0.2);
        const radius = (a: number) => 25 + cut * Math.sin(lobes * a) + 2 * Math.cos(2 * a);
        const pressure = (a: number) => rimBulge * (0.66 + 0.3 * Math.sin(3 * a) + 0.13 * Math.cos(7 * a));
        ctx.save();
        ctx.translate(col * 106 + start + r() * 14 - 7, row * 92 + yShift + r() * 12 - 6);
        ctx.rotate(r() * tau);
        const die = (extra: number, wet: boolean, fill: string, stroke: string) => {
          ctx.beginPath();
          for (let n = 0; n < 96; n++) {
            const a = n * tau / 96;
            const d = radius(a) + extra + (wet ? pressure(a) : 0);
            ctx.lineTo(d * Math.cos(a), d * Math.sin(a));
          }
          ctx.closePath();
          ctx.fillStyle = fill;
          ctx.fill();
          ctx.lineWidth = line;
          ctx.strokeStyle = stroke;
          ctx.stroke();
        };
        die(0, true, dye, dye);
        const rays = Math.round(172 / dotPitch);
        ctx.fillStyle = dye;
        ctx.beginPath();
        for (let j = 0; j < rays; j++) {
          const a = j * tau / rays;
          const push = pressure(a);
          const count = 2 + Math.floor(r() * 1.5 + push / 9);
          for (let k = 0; k < count; k++) {
            const d = radius(a) + push + (k + 0.56) * dotPitch * 0.83;
            const size = Math.max(52 / unit, dotPitch * (0.32 - 0.18 * k / count));
            const x = d * Math.cos(a), y = d * Math.sin(a);
            ctx.moveTo(x + size, y);
            ctx.arc(x, y, size, 0, tau);
          }
        }
        ctx.fill();
        ctx.translate(-1.3, -1.9);
        die(0, false, bg, ink);
        ctx.translate(1.3, 2);
        die(-4, false, lerpColor(bg, pigment, 0.22), bg);
        // The centre of the die was never inked. Leave a bevel at the recess.
        ctx.translate(0, 1.8);
        die(-8, false, bg, lerpColor(bg, ink, 0.5));
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
