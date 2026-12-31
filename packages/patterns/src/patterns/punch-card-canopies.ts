import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slatTilt', label: 'Slat tilt', min: 10, max: 32, step: 1, defaultValue: 21 },
  { type: 'slider', key: 'holeSpan', label: 'Hole span', min: 5, max: 13, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const punchCardCanopies: PatternGenerator = {
  name: 'punch-card-canopies',
  displayName: 'Punch Card Canopies',
  description: 'Punched cards bend into little pitched roofs. Each slot sends a shaft of light to its own patch of soil where pairs of seed leaves are just unfolding.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slatTilt = getParam(options, paramDefs, 'slatTilt');
    const holeSpan = getParam(options, paramDefs, 'holeSpan');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(50, Math.min(width, height) * 0.35 / granularity);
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

    const phase = layout() * 100, sun = layout() * 18 - 9;
    const weight = Math.max(1.45, 70 / unit);
    const slab = (color: string, ...p: number[]) => {
      ctx.beginPath();
      for (let k = 0; k < p.length; k += 2) ctx.lineTo(p[k], p[k + 1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = weight;
      ctx.strokeStyle = ink;
      ctx.stroke();
    };
    for (let j = Math.floor((-halfH - phase - 50) / 103); j * 103 + phase < halfH + 65; j++) {
      const slide = place(j)() * 118;
      for (let i = Math.floor((-halfW - slide - 63) / 119); i * 119 + slide < halfW + 65; i++) {
        const r = place(i, j);
        const hue = Math.floor(r() * fgColors.length);
        const card = paint(hue);
        const tilt = slatTilt * (0.78 + r() * 0.33);
        const apex = -18 - tilt;
        ctx.save();
        ctx.translate(i * 119 + slide, j * 103 + phase);
        ctx.fillStyle = ink;
        for (const x of [-42, 42]) ctx.fillRect(x, apex + 2, 2.5, 33 - apex);
        slab(lerpColor(bg, card, 0.5), -47, 33, 51, 33, 48, 44, -43, 44);
        slab(ink, -54, 19, 40, 19, 51, 33, -47, 33);
        slab(lerpColor(card, ink, 0.45), -54, apex + 13, -42, apex, 42, apex, 32, apex + 13);
        slab(card, -42, apex, 42, apex, 54, -9, -30, -9);
        // The narrow feed perforations continue over the fold.
        ctx.fillStyle = bg;
        for (let h = 0; h < 10; h++) ctx.fillRect(h * 8 - 38, apex + 2, 3.4, 2.6);
        const skip = Math.floor(r() * 5);
        for (let k = 0; k < 5; k++) {
          const x = k * 16 - 32;
          if (k === skip) continue;
          const a = x + (k % 2 ? 4 : -1), y = apex + (k % 2 ? 0.72 : 0.48) * (-9 - apex);
          const d = holeSpan / 2;
          const patch = x + sun;
          ctx.fillStyle = bg;
          ctx.beginPath();
          ctx.ellipse(a, y, d, 3.9, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = lerpColor(card, bg, 0.62);
          ctx.globalAlpha = 0.48;
          ctx.beginPath();
          ctx.moveTo(a - d, y);
          ctx.lineTo(a + d, y);
          ctx.lineTo(patch + d, 27);
          ctx.lineTo(patch - d, 27);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.fillStyle = bg;
          ctx.beginPath();
          ctx.ellipse(patch, 27, d + 1, 2.8, 0, 0, Math.PI * 2);
          ctx.fill();
          const top = 19 - r() * 15;
          ctx.beginPath();
          ctx.moveTo(patch, 25);
          ctx.quadraticCurveTo(patch - 2, top + 7, patch, top);
          ctx.stroke();
          for (const sign of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(patch, top + 2);
            ctx.quadraticCurveTo(patch + sign * 8, top + 3, patch + sign * 7, top - 6);
            ctx.quadraticCurveTo(patch + sign * 1.5, top - 6, patch, top + 2);
            ctx.fillStyle = paint(hue + k + 1);
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
