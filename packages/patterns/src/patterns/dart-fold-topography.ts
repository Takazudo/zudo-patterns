import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dartAngle', label: 'Dart angle', min: 30, max: 68, step: 1, defaultValue: 46 },
  { type: 'slider', key: 'contourGap', label: 'Contour gap', min: 6, max: 13, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const dartFoldTopography: PatternGenerator = {
  name: 'dart-fold-topography',
  displayName: 'Dart Fold Topography',
  description:
    'A dressmaking dart pinches a paper pattern into a peak. Paired contour ends meet along the stitched wedge, with pinheads and cut notches marking the margins.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dartAngle = getParam(options, paramDefs, 'dartAngle');
    const contourGap = getParam(options, paramDefs, 'contourGap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.00315) / granularity);
    const hx = width / (2 * unit),
      hy = height / (2 * unit);
    const scene = forkRand(rand),
      at = forkPlaces(rand);
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(bg, strongest) >= 3 ? strongest : contrastRatio(bg, '#000000') > 4.5 ? '#000000' : '#ffffff';
    const dyes = fgColors.map((c) => (contrastRatio(c, bg) < 1.6 ? lerpColor(c, ink, 0.55) : c));
    const dye = (n: number) => dyes[wrapIndex(n, dyes.length)];
    const fine = unit >= 0.65;
    const stroke = (color: string, w: number) => {
      ctx.lineWidth = Math.max(w, 0.8 / unit);
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    const disc = (x: number, y: number, r: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    };
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const lift = (scene() - 0.5) * 70,
      widthStep = 116 + scene() * 10;
    const angle = (dartAngle * Math.PI) / 360;
    for (let j = Math.floor((-hy - lift - 77) / 105); j * 105 + lift < hy + 77; j++) {
      const row = at(j),
        slide = row() * widthStep;
      for (let i = Math.floor((-hx - slide - 80) / widthStep); i * widthStep + slide < hx + 80; i++) {
        const x = i * widthStep + slide,
          y = j * 105 + lift;
        if (x + 80 < -hx || y + 77 < -hy) continue;
        const randPeak = at(i, j),
          rise = 40 + randPeak() * 9;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((randPeak() - 0.5) * 0.45 + (randPeak() < 0.35 ? Math.PI : 0));
        const ridge = dye(i + j),
          shade = dye(i - j + 1);
        ctx.beginPath();
        ctx.moveTo(-54, -43);
        ctx.lineTo(-32, -43);
        ctx.lineTo(-27, -36);
        ctx.lineTo(-22, -43);
        ctx.lineTo(31, -43);
        ctx.quadraticCurveTo(30, -16, 55, -15);
        ctx.lineTo(51, 47);
        ctx.lineTo(-53, 47);
        ctx.quadraticCurveTo(-43, 17, -54, -43);
        ctx.closePath();
        ctx.fillStyle = lerpColor(bg, ridge, 0.15);
        ctx.fill();
        stroke(ink, 2);
        ctx.translate((randPeak() - 0.5) * 10, -9);
        const right = Math.sin(angle),
          down = Math.cos(angle);
        // The contours start and finish at matched points either side of the dart.
        const lean = randPeak() * 13 - 6;
        for (let r = rise; r > 3; r -= contourGap) {
          const k = r / rise;
          ctx.beginPath();
          ctx.moveTo(right * r, down * r);
          ctx.bezierCurveTo(37 * k, 43 * k, 56 * k, -3 * k, 34 * k, -14 * k);
          ctx.bezierCurveTo(12 * k, -35 * k, (-23 + lean) * k, -33 * k, -36 * k, -10 * k);
          ctx.bezierCurveTo(-52 * k, 8 * k, -31 * k, 42 * k, -right * r, down * r);
          ctx.lineTo(0, 0);
          ctx.closePath();
          ctx.fillStyle = lerpColor(bg, ridge, 0.24 + 0.7 * (1 - k));
          ctx.fill();
          stroke(ink, 2.3);
        }
        const base = 55 * Math.tan(angle);
        ctx.beginPath();
        ctx.moveTo(-base, 55);
        ctx.lineTo(0, 0);
        ctx.lineTo(base, 55);
        ctx.closePath();
        ctx.fillStyle = shade;
        ctx.fill();
        stroke(ink, 2);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(base, 55);
        ctx.lineTo(0, 55);
        ctx.closePath();
        ctx.fillStyle = ink;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, 4);
        ctx.lineTo(0, 54);
        ctx.setLineDash([4, 3]);
        stroke(bg, 2.5);
        ctx.setLineDash([]);
        for (let r = rise; r > 6; r -= contourGap) {
          ctx.beginPath();
          ctx.moveTo(-right * r, down * r);
          ctx.lineTo(0, r);
          ctx.lineTo(right * r, down * r);
          stroke(bg, 1.4);
        }
        disc(0, 0, 5, ink);
        disc(0, 0, 2.7, bg);
        if (fine) {
          const px = randPeak() < 0.5 ? -36 : 33;
          ctx.beginPath();
          ctx.moveTo(px, -25);
          ctx.lineTo(px + 8, -5);
          stroke(bg, 4);
          stroke(ink, 1.6);
          disc(px, -25, 4, shade);
          stroke(ink, 1);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
