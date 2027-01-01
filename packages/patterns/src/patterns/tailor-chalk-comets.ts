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
  { type: 'slider', key: 'bladeAngle', label: 'Blade angle', min: 20, max: 58, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'tailWidth', label: 'Tail width', min: 8, max: 22, step: 1, defaultValue: 16 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const tailorChalkComets: PatternGenerator = {
  name: 'tailor-chalk-comets',
  displayName: 'Tailor Chalk Comets',
  description:
    'Dressmaking shears act as the pivot of a clockwork sky. Triangular tailor chalk sweeps broad boomerang tails around the open blades, scattering chips as it turns.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bladeAngle = getParam(options, paramDefs, 'bladeAngle');
    const tailWidth = getParam(options, paramDefs, 'tailWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.0029) / granularity);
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

    const phase = scene() * 122,
      incline = (scene() - 0.5) * 1.4;
    for (let j = Math.floor((-hy - phase - 79) / 122); j * 122 + phase < hy + 79; j++) {
      const shift = at(j)() * 141;
      for (let i = Math.floor((-hx - shift - 79) / 141); i * 141 + shift < hx + 79; i++) {
        const x = i * 141 + shift,
          y = j * 122 + phase;
        if (Math.abs(x) > hx + 78 || Math.abs(y) > hy + 78) continue;
        const orbit = at(i, j);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(incline + (orbit() - 0.5) * 1.4 + (orbit() < 0.5 ? 0 : Math.PI));
        const steel = dye(i - j),
          grip = dye(i + j + 1);
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.scale(side, side);
          ctx.rotate((orbit() - 0.5) * 0.45);
          const trail = dye(i + j + side);
          const width = tailWidth * (0.85 + orbit() * 0.2);
          // The broad elbow of the comet wraps the cutting circle.
          ctx.beginPath();
          ctx.moveTo(-60, 0);
          ctx.quadraticCurveTo(-30, -65, 4, -60);
          ctx.quadraticCurveTo(22, -58, 43, -40);
          ctx.bezierCurveTo(5 + width, -54 + width, -9, -67 + 2 * width, -60, 0);
          ctx.closePath();
          ctx.fillStyle = trail;
          ctx.fill();
          stroke(ink, 1.8);
          if (fine) {
            ctx.beginPath();
            ctx.moveTo(-46, -24);
            ctx.quadraticCurveTo(-17, -66, 9, -56);
            stroke(bg, 1.6);
          }
          ctx.translate(40, -42);
          ctx.rotate(orbit() * 3);
          ctx.beginPath();
          ctx.moveTo(-5, -11);
          ctx.quadraticCurveTo(0, -17, 5, -10);
          ctx.lineTo(14, 5);
          ctx.quadraticCurveTo(17, 12, 8, 12);
          ctx.lineTo(-10, 12);
          ctx.quadraticCurveTo(-17, 10, -13, 3);
          ctx.closePath();
          ctx.fillStyle = bg;
          ctx.fill();
          stroke(ink, 3);
          ctx.beginPath();
          ctx.moveTo(-6, 5);
          ctx.lineTo(1, -6);
          ctx.lineTo(7, 5);
          stroke(trail, 4);
          if (fine) {
            disc(-19, 3, 2.4, ink);
            disc(-22, 10, 1.6, trail);
          }
          ctx.restore();
        }
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.rotate((side * bladeAngle * Math.PI) / 360);
          ctx.beginPath();
          ctx.moveTo(-26, -4);
          ctx.lineTo(51, -2);
          ctx.quadraticCurveTo(43, 6, 4, 7);
          ctx.lineTo(-26, 3);
          ctx.closePath();
          ctx.fillStyle = lerpColor(steel, bg, side > 0 ? 0.24 : 0.5);
          ctx.fill();
          stroke(bg, 6);
          stroke(ink, 2.6);
          ctx.beginPath();
          ctx.moveTo(3, 3);
          ctx.lineTo(40, 0);
          stroke(bg, 2.1);
          const big = side === 1;
          ctx.beginPath();
          ctx.ellipse(-34, -side * 8, big ? 16 : 12, 10, 0, 0, Math.PI * 2);
          ctx.fillStyle = bg;
          ctx.fill();
          stroke(ink, 8);
          stroke(grip, 4);
          ctx.restore();
        }
        disc(0, 0, 7, ink);
        disc(0, 0, 4, bg);
        if (fine) {
          ctx.beginPath();
          ctx.moveTo(-2, 2);
          ctx.lineTo(2, -2);
          stroke(ink, 1.4);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
