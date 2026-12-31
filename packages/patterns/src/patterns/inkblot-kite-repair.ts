import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, blobPoints, traceClosedPath } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sparAngle', label: 'Spar angle', min: -24, max: 24, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'bleedRadius', label: 'Bleed radius', min: 31, max: 44, step: 1, defaultValue: 38 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const inkblotKiteRepair: PatternGenerator = {
  name: 'inkblot-kite-repair',
  displayName: 'Inkblot Kite Repair',
  description: 'A diamond of bare paper tears through each wet inkblot. Bowed spars, knotted laces and a fluttering tail hold the bleeding halves of the kite together.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sparAngle = getParam(options, paramDefs, 'sparAngle');
    const bleedRadius = getParam(options, paramDefs, 'bleedRadius');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(52, Math.min(width, height) * 0.35 / granularity);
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

    const tau = Math.PI * 2;
    const lean = (layout() - 0.5) * 0.73;
    const shift = layout() * 102;
    const pen = Math.max(1.35, 72 / unit);
    const line = (color: string, width: number, ...xy: number[]) => {
      ctx.beginPath();
      for (let k = 0; k < xy.length; k += 2) ctx.lineTo(xy[k], xy[k + 1]);
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    for (let j = Math.floor((-halfH - shift - 81) / 118); j * 118 + shift < halfH + 52; j++) {
      const row = j % 2 * 51 + place(j)() * 25;
      for (let i = Math.floor((-halfW - row - 70) / 108); i * 108 + row < halfW + 70; i++) {
        const r = place(i, j);
        const drops = forkRand(r);
        const stain = lerpColor(paint(Math.floor(r() * fgColors.length)), ink, 0.38);
        const bow = paint(i + j + 1);
        const radius = bleedRadius * (0.9 + r() * 0.16);
        const side = r() < 0.5 ? 1 : -1;
        ctx.save();
        ctx.translate(row + i * 108 + r() * 10, j * 118 + shift - 8);
        ctx.rotate(lean + (r() - 0.5) * 0.62);
        const blot = blobPoints(r, { x: 0, y: 0, rx: radius, ry: radius * 0.98, points: 30, irregularity: 0.21 });
        for (const scale of [1.1, 1]) {
          ctx.save();
          ctx.scale(scale, scale);
          ctx.beginPath();
          traceClosedPath(ctx, blot);
          ctx.fillStyle = scale > 1 ? lerpColor(stain, bg, 0.7) : stain;
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = stain;
        for (let n = 0; n < 11; n++) {
          const a = tau * drops(), d = radius + drops() * 14;
          ctx.beginPath();
          ctx.arc(d * Math.cos(a), d * Math.sin(a), 1 + 2.25 * drops(), 0, tau);
          ctx.fill();
        }
        const bend = Math.tan(sparAngle * Math.PI / 180);
        const left = -6 - 24 * bend, right = -6 + 24 * bend;
        ctx.beginPath();
        ctx.moveTo(0, -31);
        ctx.lineTo(-24, left);
        ctx.lineTo(0, 33);
        ctx.lineTo(24, right);
        ctx.closePath();
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = pen;
        ctx.strokeStyle = ink;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -27);
        ctx.lineTo(20, right);
        ctx.lineTo(2, 25);
        ctx.fillStyle = lerpColor(bg, bow, 0.37);
        ctx.fill();
        for (const s of [-1, 1]) {
          const y = s > 0 ? right : left;
          for (let k = 0; k < 3; k++) {
            const x = s * (22 - 3 * k);
            const h = y + (33 - y) * (k + 1) / 8;
            line(bg, pen, x + s * 6, h + 3, x, h);
            line(ink, pen, x, h, x - s * 6, h - 3);
          }
        }
        for (const color of [bg, ink]) {
          line(color, color === bg ? pen * 3 : pen * 1.45, 0, -35, 0, 35);
          ctx.beginPath();
          ctx.moveTo(-29, left);
          ctx.quadraticCurveTo(0, -17, 29, right);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(0, 32);
        ctx.bezierCurveTo(6, 52, side * 32, 47, side * 29, 69);
        ctx.stroke();
        ctx.translate(side * 16, 51);
        ctx.rotate(side * 0.6);
        ctx.beginPath();
        ctx.moveTo(-6, -6);
        ctx.lineTo(7, 6);
        ctx.lineTo(6, -6);
        ctx.lineTo(-7, 6);
        ctx.closePath();
        ctx.fillStyle = bow;
        ctx.fill();
        ctx.strokeStyle = bg;
        ctx.lineWidth = pen;
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
