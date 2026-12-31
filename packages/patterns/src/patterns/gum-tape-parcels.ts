import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peelAngle', label: 'Peel angle', min: 18, max: 74, step: 1, defaultValue: 46 },
  { type: 'slider', key: 'bandWidth', label: 'Band width', min: 15, max: 34, step: 1, defaultValue: 23 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const gumTapeParcels: PatternGenerator = {
  name: 'gum-tape-parcels',
  displayName: 'Gum Tape Parcels',
  description: 'Crossed bands of gum tape frame glimpses of pottery, pears and striped socks inside a parcel. At every join one torn end curls away and casts a short hooked shadow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peelAngle = getParam(options, paramDefs, 'peelAngle');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(48, Math.min(width, height) * 0.34 / granularity);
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

    const shift = layout() * 111, rise = layout() * 96;
    const pen = Math.max(1.5, 68 / unit);
    const half = bandWidth / 2;
    const oval = (x: number, y: number, a: number, b: number, color: string) => {
      ctx.beginPath();
      ctx.ellipse(x, y, a, b, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const box = (x: number, y: number, w: number, h: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    const left = Math.floor((-halfW - shift - 36) / 110);
    const top = Math.floor((-halfH - rise - 36) / 99);
    ctx.translate(shift, rise);
    for (let j = top; j * 99 + rise < halfH; j++) {
      for (let i = left; i * 110 + shift < halfW; i++) {
        const r = place(i, j);
        const dye = lerpColor(paint(i + j * 3), ink, 0.19);
        const kind = Math.floor(r() * 3);
        ctx.save();
        ctx.translate(i * 110 + 55, j * 99 + 50);
        box(-55, -50, 110, 99, lerpColor(bg, dye, 0.15));
        oval(1, 21, 26, 5, lerpColor(bg, ink, 0.31));
        ctx.rotate((r() - 0.5) * 0.61);
        ctx.strokeStyle = ink;
        ctx.lineWidth = pen;
        if (kind === 0) {
          oval(13, -3, 14, 12, ink);
          oval(13, -3, 10, 8, bg);
          ctx.beginPath();
          ctx.moveTo(-22, -17);
          ctx.bezierCurveTo(-22, 30, -11, 23, 1, 23);
          ctx.quadraticCurveTo(15, 22, 15, -17);
          ctx.closePath();
          ctx.fillStyle = dye;
          ctx.fill();
          ctx.stroke();
          oval(-3.5, -17, 18.5, 5, bg);
          ctx.stroke();
          oval(-3.5, -16, 14, 2.6, ink);
          box(-16, -7, 3, 14, bg);
        } else if (kind === 1) {
          ctx.beginPath();
          ctx.moveTo(0, -21);
          ctx.bezierCurveTo(-10, -22, -8, -8, -18, 1);
          ctx.bezierCurveTo(-33, 29, 33, 29, 18, 1);
          ctx.bezierCurveTo(8, -8, 11, -21, 0, -21);
          ctx.fillStyle = dye;
          ctx.fill();
          ctx.stroke();
          oval(-10, 7, 2, 5, bg);
          oval(10, -23, 9, 3, ink);
          box(-1, -28, 2.5, 9, ink);
        } else {
          for (const dx of [-12, 11]) {
            box(dx - 5, -23, 15, 38, dye);
            oval(dx - 3, 14, 13, 8, dye);
            box(dx - 5, -19, 15, 3, bg);
            box(dx - 5, -12, 15, 3, bg);
            oval(dx - 11, 14, 5, 6, ink);
          }
        }
        ctx.restore();
      }
    }
    // Run the complete strips first, then lift only the upper ply at each join.
    for (let i = left; i * 110 + shift < halfW + 34; i++) {
      const x = i * 110 - half;
      box(x, -halfH - rise, bandWidth, halfH * 2, paint(i));
      box(x + 3, -halfH - rise, pen, halfH * 2, bg);
    }
    for (let j = top; j * 99 + rise < halfH + 34; j++) {
      const y = j * 99 - half;
      const tape = lerpColor(paint(j + 3), bg, 0.31);
      box(-halfW - shift, y, halfW * 2, bandWidth, tape);
      box(-halfW - shift, y + bandWidth - 4, halfW * 2, pen, ink);
      for (let i = left; i * 110 + shift < halfW + 42; i++) {
        const r = place(i, j, 3);
        const a = peelAngle * Math.PI / 180;
        const dx = 9 + 17 * Math.cos(a), dy = 4 + 18 * Math.sin(a);
        ctx.save();
        ctx.translate(i * 110, y + half);
        ctx.scale(r() < 0.5 ? -1 : 1, 1);
        box(-half, -half, bandWidth, bandWidth, lerpColor(paint(i), tape, 0.5));
        const flap = (shadow: boolean) => {
          ctx.beginPath();
          ctx.moveTo(-half, -half);
          ctx.quadraticCurveTo(0, -half + 3, dx, -half - dy);
          for (let k = 1; k <= 8; k++) ctx.lineTo(dx + (k % 2) * 2 - k / 2, -half - dy + bandWidth * k / 8);
          ctx.quadraticCurveTo(-3, half + 3, -half, half);
          ctx.closePath();
          ctx.fillStyle = shadow ? ink : lerpColor(tape, bg, 0.61);
          ctx.fill();
          ctx.strokeStyle = ink;
          ctx.lineWidth = pen;
          ctx.stroke();
        };
        ctx.save();
        ctx.translate(4, dy * 0.6);
        ctx.globalAlpha = 0.36;
        flap(true);
        ctx.restore();
        flap(false);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
